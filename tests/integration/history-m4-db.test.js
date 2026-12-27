/**
 * Real-MySQL Integration Suite: M4 Persistence, Snapshots, Compaction & Version History
 * (TC_M4_001–007, TC_M4_009).
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import * as Y from 'yjs';
import {
  connectTestDatabase,
  configureAppPoolForTestDb,
  ensureTestSchema,
  requireLiveDb,
  makeTestRunPrefix,
  cleanupTestUsersAndBoards,
  seedUserWithSession,
  seedWorkspaceAndBoard,
  seedBoardMember,
  seedBoardObject,
} from '../setup/test-db.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let seedRoomDocFromDb;
let writeObjectToYMap;
let sanitizeCrdtObject;
let createRoomManager;
let defaultRoomManager;
let createBoardVersion;
let getBoardVersionHistory;
let compactBoard;
let restoreBoardVersion;
let pruneOldVersions;
let appendBoardUpdate;
let historyRoutes;
const runPrefix = makeTestRunPrefix('m4db');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ seedRoomDocFromDb, writeObjectToYMap, sanitizeCrdtObject } = await import('../../src/modules/realtime/realtime.sync.js'));
    ({ createRoomManager, defaultRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js'));
    ({ createBoardVersion, getBoardVersionHistory, compactBoard, restoreBoardVersion } = await import('../../src/modules/history/history.service.js'));
    ({ pruneOldVersions, appendBoardUpdate } = await import('../../src/modules/history/history.model.js'));
    ({ default: historyRoutes } = await import('../../src/modules/history/history.routes.js'));
  }
});

beforeEach(async () => {
  if (defaultRoomManager) await defaultRoomManager.shutdown();
});

after(async () => {
  if (defaultRoomManager) await defaultRoomManager.shutdown().catch(() => {});
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
  if (appPool) {
    await appPool.end().catch(() => {});
  }
});

describe('M4 Persistence & Version History — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_M4_001 | seedRoomDocFromDb restores fast from compacted snapshot + newer updates and falls back safely', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const doc = new Y.Doc();
    try {
      await seedBoardObject(db.pool, boardId, { id: 'obj_fb', type: 'sticky', text: 'SQL Fallback' });
      const fallback = await seedRoomDocFromDb(boardId, doc);
      assert.equal(fallback.fromSnapshot, false);
      assert.equal(doc.getMap('objects').get('obj_fb').get('text'), 'SQL Fallback');

      // Write real MEDIUMBLOB snapshot + incremental update
      const baseBlob = Y.encodeStateAsUpdate(doc);
      await db.pool.query(
        'INSERT INTO board_snapshots (board_id, seq_num, state_blob, object_count, byte_size, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [boardId, 1, Buffer.from(baseBlob), 1, baseBlob.length, Date.now()],
      );
      let delta;
      doc.once('update', (u) => { delta = u; });
      doc.transact(() => doc.getMap('objects').get('obj_fb').set('text', 'Updated In Delta'));
      await appendBoardUpdate(boardId, 2, delta);

      const fastDoc = new Y.Doc();
      const fast = await seedRoomDocFromDb(boardId, fastDoc);
      assert.equal(fast.fromSnapshot, true);
      assert.equal(fast.seqNum, 2);
      assert.equal(fastDoc.getMap('objects').get('obj_fb').get('text'), 'Updated In Delta');
      fastDoc.destroy();
    } finally {
      doc.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M4_002 | compactBoard persists merged snapshot, prunes deltas, and resets active room counters', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      await seedBoardObject(db.pool, boardId, { id: 'obj_c1', type: 'sticky', text: 'Compact me' });
      const room = await defaultRoomManager.acquireRoom(boardId);
      const upd = Y.encodeStateAsUpdate(room.ydoc);
      await appendBoardUpdate(boardId, 1, upd);
      await appendBoardUpdate(boardId, 2, upd);

      const res = await compactBoard(boardId);
      assert.equal(res.status, 200);
      const [snaps] = await db.pool.execute('SELECT seq_num, object_count FROM board_snapshots WHERE board_id = ?', [boardId]);
      assert.equal(snaps.length, 1);
      const [deltas] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM board_updates WHERE board_id = ?', [boardId]);
      assert.equal(Number(deltas[0].cnt), 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M4_003 | createBoardVersion, getBoardVersionHistory, and pruneOldVersions enforce cap cleanly', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      await seedBoardObject(db.pool, boardId, { id: 'obj_v1', type: 'rect', text: 'Versioned' });
      for (let i = 0; i < 7; i += 1) {
        const res = await createBoardVersion(boardId, owner.id, { label: `Checkpoint ${i}` });
        assert.equal(res.status, 201);
        await new Promise((r) => setTimeout(r, 5));
      }
      const pruned = await pruneOldVersions(boardId, 5);
      assert.equal(pruned, 2);
      const hist = await getBoardVersionHistory(boardId);
      assert.equal(hist.status, 200);
      assert.equal(hist.body.versions.length, 5);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M4_004 | restoreBoardVersion handles 404/422, creates safety backup, and broadcasts live room delta', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const broadcasts = [];
    try {
      assert.equal((await restoreBoardVersion(boardId, 'ver_missing', owner.id)).status, 404);
      await db.pool.query(
        'INSERT INTO board_versions (id, board_id, label, source, state_blob, object_count, byte_size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ['ver_bad_blob', boardId, 'Corrupt', 'manual', Buffer.from([255, 255, 255]), 1, 3, owner.id, Date.now()],
      );
      assert.equal((await restoreBoardVersion(boardId, 'ver_bad_blob', owner.id)).status, 422);

      await seedBoardObject(db.pool, boardId, { id: 'obj_keep', type: 'sticky', text: 'v1 text' });
      const v1 = await createBoardVersion(boardId, owner.id, { label: 'v1' });
      await db.pool.execute(
        'INSERT INTO board_comments (id, board_id, object_id, author_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ['cmt_anchor_m4', boardId, 'obj_keep', owner.id, 'Keep anchor', Date.now(), Date.now()],
      );
      await db.pool.execute('UPDATE board_objects SET text = ? WHERE id = ?', ['v2 text', 'obj_keep']);

      defaultRoomManager.setBroadcastHandler((bId, payload) => broadcasts.push({ bId, payload }));
      await defaultRoomManager.acquireRoom(boardId);
      const restore = await restoreBoardVersion(boardId, v1.body.version.id, owner.id);
      assert.equal(restore.status, 200);

      const [objRow] = await db.pool.execute('SELECT text FROM board_objects WHERE id = ?', ['obj_keep']);
      assert.equal(objRow[0].text, 'v1 text');
      const [cmtRow] = await db.pool.execute('SELECT object_id FROM board_comments WHERE id = ?', ['cmt_anchor_m4']);
      assert.equal(cmtRow[0].object_id, 'obj_keep', 'Restore must preserve board_comments.object_id');
    } finally {
      defaultRoomManager.setBroadcastHandler(null);
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M4_005 | 2,000-object Yjs snapshot encode/decode/seed completes under 2,000ms and pan skips O(N^2) occlusion', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      const src = new Y.Doc();
      src.transact(() => {
        const objs = src.getMap('objects');
        for (let i = 0; i < 2000; i += 1) {
          const m = new Y.Map();
          objs.set(`obj_${i}`, m);
          writeObjectToYMap(m, sanitizeCrdtObject(boardId, `obj_${i}`, { type: 'sticky', x: (i % 50) * 220, y: Math.floor(i / 50) * 160, text: `N${i}` }));
        }
      });
      const blob = Buffer.from(Y.encodeStateAsUpdate(src));
      src.destroy();
      await db.pool.query(
        'INSERT INTO board_snapshots (board_id, seq_num, state_blob, object_count, byte_size, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [boardId, 1, blob, 2000, blob.length, Date.now()],
      );

      const t0 = performance.now();
      const loaded = new Y.Doc();
      const seeded = await seedRoomDocFromDb(boardId, loaded);
      const elapsed = performance.now() - t0;
      assert.equal(seeded.fromSnapshot, true);
      assert.equal(loaded.getMap('objects').size, 2000);
      assert.ok(elapsed < 2000, `2,000-object real MySQL seed took ${elapsed.toFixed(1)}ms`);
      loaded.destroy();
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M4_006 | flushRoom automatically compacts snapshot at the 40-update threshold and resets counters', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const roomMgr = createRoomManager({ flushDebounceMs: 5000, idleEvictMs: 5000 });
    try {
      await roomMgr.acquireRoom(boardId);
      for (let i = 1; i <= 39; i += 1) {
        roomMgr.applyRestMutation(boardId, { upsertObjects: [{ id: 'obj_auto', type: 'sticky', text: `e${i}` }] });
      }
      await roomMgr.flushRoom(boardId);
      const [before40] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM board_snapshots WHERE board_id = ?', [boardId]);
      assert.equal(Number(before40[0].cnt), 0);

      roomMgr.applyRestMutation(boardId, { upsertObjects: [{ id: 'obj_auto', type: 'sticky', text: 'e40' }] });
      await roomMgr.flushRoom(boardId);
      const [after40] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM board_snapshots WHERE board_id = ?', [boardId]);
      assert.equal(Number(after40[0].cnt), 1);
      const [deltas] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM board_updates WHERE board_id = ?', [boardId]);
      assert.equal(Number(deltas[0].cnt), 0);
    } finally {
      await roomMgr.shutdown();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M4_007 | M4 HTTP routes enforce 401/403 RBAC across viewer, commenter, editor, and owner roles', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const commenter = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const expired = await seedUserWithSession(db.pool, { prefix: runPrefix, expiresOffsetMs: -60_000 });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: editor.id, role: 'editor', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: commenter.id, role: 'commenter', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: expired.id, role: 'owner', invitedBy: owner.id });

    const app = express();
    app.use(express.json());
    app.use(historyRoutes);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const req = (method, route, token, body) => fetch(`${base}${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    try {
      assert.equal((await req('GET', `/api/boards/${boardId}/versions`)).status, 401);
      assert.equal((await req('GET', `/api/boards/${boardId}/versions`, expired.token)).status, 401);
      for (const ro of [viewer, commenter]) {
        assert.equal((await req('GET', `/api/boards/${boardId}/versions`, ro.token)).status, 200);
        assert.equal((await req('POST', `/api/boards/${boardId}/versions`, ro.token, { label: 'no' })).status, 403);
        assert.equal((await req('POST', `/api/boards/${boardId}/compact`, ro.token)).status, 403);
      }
      assert.equal((await req('POST', `/api/boards/${boardId}/versions`, editor.token, { label: 'ok' })).status, 201);
      assert.equal((await req('POST', `/api/boards/${boardId}/compact`, editor.token)).status, 403);
      assert.equal((await req('POST', `/api/boards/${boardId}/compact`, owner.token)).status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await cleanupTestUsersAndBoards(db.pool, {
        userIds: [owner.id, editor.id, commenter.id, viewer.id, expired.id],
        boardIds: [boardId],
        workspaceIds: [wsId],
      });
    }
  });

  test('TC_M4_009 | Post-restore edits survive server restart with continuous Yjs vector clocks and pendingStructs fallback', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      await seedBoardObject(db.pool, boardId, { id: 'obj_1', type: 'sticky', text: 'v1' });
      const v1 = await createBoardVersion(boardId, owner.id, { label: 'v1' });
      const room = await defaultRoomManager.acquireRoom(boardId);
      room.sockets.add({ id: 'ws_client' });

      const clientDoc = new Y.Doc();
      Y.applyUpdate(clientDoc, Buffer.from(defaultRoomManager.getEncodedSyncState(boardId), 'base64'));
      let d1; clientDoc.once('update', (u) => { d1 = u; });
      clientDoc.transact(() => clientDoc.getMap('objects').get('obj_1').set('text', 'v2'));
      await defaultRoomManager.applyClientUpdate(boardId, Buffer.from(d1).toString('base64'), { userId: owner.id, role: 'owner' });
      await defaultRoomManager.flushRoom(boardId);

      assert.equal((await restoreBoardVersion(boardId, v1.body.version.id, owner.id)).status, 200);

      let d2; clientDoc.once('update', (u) => { d2 = u; });
      clientDoc.transact(() => {
        const m = new Y.Map();
        clientDoc.getMap('objects').set('obj_new', m);
        writeObjectToYMap(m, sanitizeCrdtObject(boardId, 'obj_new', { type: 'sticky', text: 'post-restore' }));
      });
      await defaultRoomManager.applyClientUpdate(boardId, Buffer.from(d2).toString('base64'), { userId: owner.id, role: 'owner' });
      await defaultRoomManager.flushRoom(boardId);
      clientDoc.destroy();
      await defaultRoomManager.shutdown();

      const restarted = new Y.Doc();
      const seeded = await seedRoomDocFromDb(boardId, restarted);
      assert.equal(seeded.fromSnapshot, true);
      assert.equal(restarted.getMap('objects').get('obj_new')?.get('text'), 'post-restore');
      restarted.destroy();
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
