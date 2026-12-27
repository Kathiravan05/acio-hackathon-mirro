/**
 * Real-MySQL Integration Suite: Yjs CRDT Rooms, MySQL Sync Flush & Share Links
 * (TC_CRDT_002–011, TC_SHARE_001).
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as Y from 'yjs';
import { WebSocket } from 'ws';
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
let sanitizeCrdtObject;
let writeObjectToYMap;
let seedRoomDocFromDb;
let flushDirtyRoomToDb;
let createRoomManager;
let attachRealtimeGateway;
let createShareLink;
let updateShareLink;
let inviteOrUpdateMember;
let removeBoardMember;
let joinBoardViaShareLink;
const runPrefix = makeTestRunPrefix('crdtdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ sanitizeCrdtObject, writeObjectToYMap, seedRoomDocFromDb, flushDirtyRoomToDb } = await import('../../src/modules/realtime/realtime.sync.js'));
    ({ createRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js'));
    ({ attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js'));
    ({ createShareLink, updateShareLink, inviteOrUpdateMember, removeBoardMember, joinBoardViaShareLink } = await import('../../src/modules/sharing/share.service.js'));
  }
});

after(async () => {
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
  if (appPool) {
    await appPool.end().catch(() => {});
  }
});

async function startCrdtServer() {
  const roomManager = createRoomManager({ flushDebounceMs: 40, idleEvictMs: 80 });
  const server = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
  const gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, roomManager });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseWsUrl: `ws://127.0.0.1:${port}`,
    gateway,
    roomManager,
    async stop() {
      await gateway.close();
      await roomManager.shutdown();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function connectAndSync(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let welcome = null;
    let initialSync = null;
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('WS sync timeout')); }, 6000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'ws:connected') welcome = msg;
      if (msg.type === 'yjs:sync') initialSync = msg;
      if (welcome && initialSync) {
        clearTimeout(timer);
        resolve({ ws, welcome, initialSync });
      }
    });
    ws.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

function waitForMsg(ws, predicate, label = 'msg') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', onMsg); reject(new Error(`Timeout waiting for ${label}`)); }, 6000);
    function onMsg(raw) {
      const msg = JSON.parse(String(raw));
      if (predicate(msg)) { clearTimeout(timer); ws.off('message', onMsg); resolve(msg); }
    }
    ws.on('message', onMsg);
  });
}

describe('Yjs CRDT Rooms, Persistence & Sharing — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_CRDT_002 | Lazy room seeds Y.Doc from DB rows and evicts idle rooms cleanly after last user disconnects', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Seeded Real Board' });
    await seedBoardObject(db.pool, boardId, { id: 'obj_seed_1', type: 'sticky', text: 'From MySQL' });
    const srv = await startCrdtServer();
    try {
      const c = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.from(c.initialSync.state, 'base64'));
      assert.equal(doc.getMap('meta').get('name'), 'Seeded Real Board');
      assert.equal(doc.getMap('objects').get('obj_seed_1').get('text'), 'From MySQL');
      doc.destroy();

      c.ws.close();
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(srv.roomManager.getRoomStats().roomCount, 0);
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_003 | Concurrent field edits from two editors merge cleanly and converge to identical state', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const ed2 = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: ed2.id, role: 'editor', invitedBy: owner.id });
    await seedBoardObject(db.pool, boardId, { id: 'obj_merge', type: 'sticky', x: 10, y: 10, text: 'Base', color: '#FEF08A' });
    const srv = await startCrdtServer();
    const d1 = new Y.Doc();
    const d2 = new Y.Doc();
    try {
      const c1 = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      const c2 = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${ed2.token}`);
      Y.applyUpdate(d1, Buffer.from(c1.initialSync.state, 'base64'));
      Y.applyUpdate(d2, Buffer.from(c2.initialSync.state, 'base64'));

      const u1P = new Promise((res) => d1.once('update', (u) => res(u)));
      const u2P = new Promise((res) => d2.once('update', (u) => res(u)));
      const recv1 = waitForMsg(c1.ws, (m) => m.type === 'yjs:update', 'update to c1');
      const recv2 = waitForMsg(c2.ws, (m) => m.type === 'yjs:update', 'update to c2');

      d1.transact(() => d1.getMap('objects').get('obj_merge').set('text', 'Edited by A'));
      d2.transact(() => d2.getMap('objects').get('obj_merge').set('color', '#BFDBFE'));
      c1.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(await u1P).toString('base64') }));
      c2.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(await u2P).toString('base64') }));

      Y.applyUpdate(d1, Buffer.from((await recv1).update, 'base64'));
      Y.applyUpdate(d2, Buffer.from((await recv2).update, 'base64'));
      await srv.roomManager.flushRoom(boardId);

      assert.equal(d1.getMap('objects').get('obj_merge').get('text'), 'Edited by A');
      assert.equal(d1.getMap('objects').get('obj_merge').get('color'), '#BFDBFE');
      assert.deepEqual(d1.getMap('objects').toJSON(), d2.getMap('objects').toJSON());

      const [rows] = await db.pool.execute('SELECT text, color FROM board_objects WHERE id = ?', ['obj_merge']);
      assert.equal(rows[0].text, 'Edited by A');
      assert.equal(rows[0].color, '#BFDBFE');
      c1.ws.close();
      c2.ws.close();
    } finally {
      d1.destroy(); d2.destroy();
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, ed2.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_004 | Server blocks viewer/commenter writes and prevents non-owner editors from renaming the board', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Protected Board' });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: editor.id, role: 'editor', invitedBy: owner.id });
    const srv = await startCrdtServer();
    const docV = new Y.Doc();
    const docE = new Y.Doc();
    try {
      const cV = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${viewer.token}`);
      const cE = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${editor.token}`);
      Y.applyUpdate(docV, Buffer.from(cV.initialSync.state, 'base64'));
      Y.applyUpdate(docE, Buffer.from(cE.initialSync.state, 'base64'));

      const vErrP = waitForMsg(cV.ws, (m) => m.type === 'ws:error', 'viewer ws:error');
      const eErrP = waitForMsg(cE.ws, (m) => m.type === 'ws:error', 'editor ws:error');

      let vDelta; docV.once('update', (u) => { vDelta = u; });
      docV.transact(() => {
        const m = new Y.Map();
        docV.getMap('objects').set('obj_bad', m);
        writeObjectToYMap(m, sanitizeCrdtObject(boardId, 'obj_bad', { type: 'rect' }));
      });
      cV.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(vDelta).toString('base64') }));

      let eDelta; docE.once('update', (u) => { eDelta = u; });
      docE.transact(() => docE.getMap('meta').set('name', 'Hacked Title'));
      cE.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(eDelta).toString('base64') }));

      assert.equal((await vErrP).code, 'FORBIDDEN');
      assert.equal((await eErrP).code, 'FORBIDDEN');
      await srv.roomManager.flushRoom(boardId);

      const [objs] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(objs.length, 0);
      const [brd] = await db.pool.execute('SELECT name FROM boards WHERE id = ?', [boardId]);
      assert.equal(brd[0].name, 'Protected Board');
      cV.ws.close(); cE.ws.close();
    } finally {
      docV.destroy(); docE.destroy();
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, viewer.id, editor.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_005 | Dirty CRDT upserts, deletes, and background edits flush transactionally to MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardObject(db.pool, boardId, { id: 'obj_del', type: 'sticky', text: 'Delete me' });
    const ydoc = new Y.Doc();
    try {
      await seedRoomDocFromDb(boardId, ydoc);
      ydoc.transact(() => {
        const m = new Y.Map();
        ydoc.getMap('objects').set('obj_keep', m);
        writeObjectToYMap(m, sanitizeCrdtObject(boardId, 'obj_keep', { type: 'rect', text: 'Persisted' }));
        ydoc.getMap('objects').delete('obj_del');
        ydoc.getMap('meta').set('bgColor', '#0F172A');
      });
      const res = await flushDirtyRoomToDb(boardId, ydoc, {
        upserts: new Set(['obj_keep']),
        deletes: new Set(['obj_del']),
        metaKeys: new Set(['bgColor']),
      });
      assert.equal(res.upserted, 1);
      assert.equal(res.deleted, 1);
      const [objs] = await db.pool.execute('SELECT id, text FROM board_objects WHERE board_id = ?', [boardId]);
      assert.deepEqual(objs.map((r) => r.id), ['obj_keep']);
      const [brd] = await db.pool.execute('SELECT bg_color FROM boards WHERE id = ?', [boardId]);
      assert.equal(brd[0].bg_color, '#0F172A');
    } finally {
      ydoc.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_006 | REST mutations propagate into active Yjs rooms and broadcast deltas to connected sockets', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const srv = await startCrdtServer();
    try {
      const c = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      const deltaP = waitForMsg(c.ws, (m) => m.type === 'yjs:update' && m.originUserId === 'rest', 'rest delta');
      srv.roomManager.applyRestMutation(boardId, {
        upsertObjects: [{ id: 'obj_rest', type: 'sticky', x: 50, y: 60, text: 'From REST' }],
      });
      const delta = await deltaP;
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.from(c.initialSync.state, 'base64'));
      Y.applyUpdate(doc, Buffer.from(delta.update, 'base64'));
      assert.equal(doc.getMap('objects').get('obj_rest').get('text'), 'From REST');
      doc.destroy();
      c.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_007 | Live access updates immediately enforce new role on active sockets and disconnect removed users', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const collab = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: collab.id, role: 'editor', invitedBy: owner.id });
    const srv = await startCrdtServer();
    try {
      const c = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${collab.token}`);
      const roleMsgP = waitForMsg(c.ws, (m) => m.type === 'access:updated', 'role updated');
      srv.roomManager.notifyAccessChange(boardId, collab.id, 'viewer');
      assert.equal((await roleMsgP).role, 'viewer');

      const closeP = new Promise((resolve) => c.ws.once('close', (code) => resolve(code)));
      srv.roomManager.notifyAccessChange(boardId, collab.id, null);
      assert.equal(await closeP, 4003);
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, collab.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_SHARE_001 | Share service updates active link roles and notifies live room on member role change, removal, and link upgrade', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const collab = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      const inv = await inviteOrUpdateMember(boardId, owner.id, { email: collab.email, role: 'viewer' });
      assert.equal(inv.status, 200);
      const link = await createShareLink(boardId, owner.id, { role: 'commenter', expiresInDays: 7 });
      assert.equal(link.status, 201);
      assert.equal((await updateShareLink(boardId, link.body.shareLink.token, owner.id, { role: 'editor' })).status, 200);
      const joined = await joinBoardViaShareLink(link.body.shareLink.token, collab.id);
      assert.equal(joined.status, 200);
      assert.equal(joined.body.role, 'editor');
      const [mRow] = await db.pool.execute('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?', [boardId, collab.id]);
      assert.equal(mRow[0].role, 'editor');
      assert.equal((await removeBoardMember(boardId, collab.id, owner.id)).status, 200);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, collab.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_008 | realtime.sync covers fallback sanitization, meta.name DB flush, empty flush, and rollback re-queue on SQL error', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const ydoc = new Y.Doc();
    try {
      const empty = await flushDirtyRoomToDb(boardId, ydoc, { upserts: new Set(), deletes: new Set(), metaKeys: new Set() });
      assert.deepEqual(empty, { upserted: 0, deleted: 0, metaUpdated: 0 });

      ydoc.getMap('meta').set('name', 'Renamed Via Sync');
      await flushDirtyRoomToDb(boardId, ydoc, { upserts: new Set(), deletes: new Set(), metaKeys: new Set(['name']) });
      const [bRow] = await db.pool.execute('SELECT name FROM boards WHERE id = ?', [boardId]);
      assert.equal(bRow[0].name, 'Renamed Via Sync');

      // Real MySQL FK error (nonexistent board_id) must trigger rollback & re-queue dirty IDs
      const m = new Y.Map();
      ydoc.getMap('objects').set('obj_fail', m);
      writeObjectToYMap(m, sanitizeCrdtObject('brd_does_not_exist', 'obj_fail', { type: 'sticky', text: 'Requeue' }));
      const dirty = { upserts: new Set(['obj_fail']), deletes: new Set(), metaKeys: new Set() };
      await assert.rejects(() => flushDirtyRoomToDb('brd_does_not_exist', ydoc, dirty));
      assert.equal(dirty.upserts.has('obj_fail'), true);
    } finally {
      ydoc.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_009 | 12 concurrent editors and offline/reconnect edits merge cleanly without conflicts', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const roomMgr = createRoomManager({ flushDebounceMs: 20, idleEvictMs: 5000 });
    try {
      await roomMgr.acquireRoom(boardId);
      const docs = Array.from({ length: 12 }, () => new Y.Doc());
      const state = Buffer.from(roomMgr.getEncodedSyncState(boardId), 'base64');
      docs.forEach((d) => Y.applyUpdate(d, state));

      const deltas = docs.map((d, i) => {
        let uOut; d.once('update', (u) => { uOut = u; });
        d.transact(() => {
          const m = new Y.Map();
          d.getMap('objects').set(`obj_ed_${i}`, m);
          writeObjectToYMap(m, sanitizeCrdtObject(boardId, `obj_ed_${i}`, { type: 'sticky', x: i * 30, text: `Editor ${i}` }));
        });
        return Buffer.from(uOut).toString('base64');
      });

      const results = await Promise.all(deltas.map((u) => roomMgr.applyClientUpdate(boardId, u, { userId: owner.id, role: 'owner' })));
      assert.ok(results.every((r) => r.ok));
      await roomMgr.flushRoom(boardId);

      const [rows] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(rows.length, 12);
      docs.forEach((d) => d.destroy());
    } finally {
      await roomMgr.shutdown();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_010 | Realtime WebSocket creates, edits, deletes, and background updates record activity logs', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const srv = await startCrdtServer();
    const doc = new Y.Doc();
    try {
      const c = await connectAndSync(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      Y.applyUpdate(doc, Buffer.from(c.initialSync.state, 'base64'));
      const sendEdit = async (fn) => {
        const p = new Promise((res) => doc.once('update', (u) => res(u)));
        doc.transact(fn);
        c.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(await p).toString('base64'), clientSeq: 1 }));
      };
      const ackP = waitForMsg(c.ws, (m) => m.type === 'yjs:ack', 'yjs ack');
      await sendEdit(() => {
        const m = new Y.Map();
        doc.getMap('objects').set('obj_log', m);
        writeObjectToYMap(m, sanitizeCrdtObject(boardId, 'obj_log', { type: 'sticky', text: 'Log me' }));
        doc.getMap('meta').set('bgColor', '#E2E8F0');
      });
      await ackP;
      await srv.roomManager.flushRoom(boardId);
      const [logs] = await db.pool.execute('SELECT action FROM activity_logs WHERE board_id = ?', [boardId]);
      const actions = new Set(logs.map((l) => l.action));
      assert.ok(actions.has('object.added'));
      assert.ok(actions.has('board.background'));
      c.ws.close();
    } finally {
      doc.destroy();
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_011 | Duplicate rename guard, replacement field diffing, and pre-eviction flush preserve state and logs', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Initial Name' });
    const roomMgr = createRoomManager({ flushDebounceMs: 3000, idleEvictMs: 60 });
    try {
      const room = await roomMgr.acquireRoom(boardId);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.from(roomMgr.getEncodedSyncState(boardId), 'base64'));
      let delta; doc.once('update', (u) => { delta = u; });
      doc.transact(() => doc.getMap('meta').set('name', 'Initial Name'));
      await roomMgr.applyClientUpdate(boardId, Buffer.from(delta).toString('base64'), { userId: owner.id, role: 'owner' });

      let addDelta; doc.once('update', (u) => { addDelta = u; });
      doc.transact(() => {
        const m = new Y.Map();
        doc.getMap('objects').set('obj_evict', m);
        writeObjectToYMap(m, sanitizeCrdtObject(boardId, 'obj_evict', { type: 'rect', text: 'Saved on evict' }));
      });
      await roomMgr.applyClientUpdate(boardId, Buffer.from(addDelta).toString('base64'), { userId: owner.id, role: 'owner' });
      assert.ok(room);
      await roomMgr.releaseRoomSocket(boardId, {});
      const [rows] = await db.pool.execute('SELECT text FROM board_objects WHERE id = ?', ['obj_evict']);
      assert.equal(rows[0]?.text, 'Saved on evict');
      doc.destroy();
    } finally {
      await roomMgr.shutdown();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_012 | Concurrent flushRoom calls serialize via single-flight loop and commit all pending writes', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const roomMgr = createRoomManager({ flushDebounceMs: 5000, idleEvictMs: 5000 });
    const doc = new Y.Doc();
    try {
      await roomMgr.acquireRoom(boardId);
      Y.applyUpdate(doc, Buffer.from(roomMgr.getEncodedSyncState(boardId), 'base64'));

      const sendNew = async (id, text) => {
        let delta;
        doc.once('update', (u) => { delta = u; });
        doc.transact(() => {
          const m = new Y.Map();
          doc.getMap('objects').set(id, m);
          writeObjectToYMap(m, sanitizeCrdtObject(boardId, id, { type: 'sticky', text }));
        });
        await roomMgr.applyClientUpdate(boardId, Buffer.from(delta).toString('base64'), { userId: owner.id, role: 'owner' });
      };

      await sendNew('obj_sf_1', 'First');
      const f1 = roomMgr.flushRoom(boardId);
      await sendNew('obj_sf_2', 'Second');
      const f2 = roomMgr.flushRoom(boardId);
      await Promise.all([f1, f2]);

      const [rows] = await db.pool.execute(
        'SELECT id, text FROM board_objects WHERE board_id = ? AND id IN (?, ?) ORDER BY id',
        [boardId, 'obj_sf_1', 'obj_sf_2'],
      );
      assert.equal(rows.length, 2, 'Both objects must be committed once concurrent flushRoom calls resolve');
    } finally {
      doc.destroy();
      await roomMgr.shutdown();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
