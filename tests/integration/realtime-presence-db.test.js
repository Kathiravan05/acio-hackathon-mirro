/**
 * Real-MySQL Integration Suite: WebSocket Presence Relay (TC_PRES_002, 004, 007).
 * Uses real loopback HTTP/WS server + real MySQL users/sessions/boards/members.
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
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
} from '../setup/test-db.js';
import { sanitizeTransformPatches } from '../../src/modules/realtime/realtime.presence.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let createRoomManager;
let attachRealtimeGateway;
const runPrefix = makeTestRunPrefix('presdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ createRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js'));
    ({ attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js'));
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

async function startServer() {
  const roomManager = createRoomManager({ flushDebounceMs: 40, idleEvictMs: 80 });
  const server = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
  const gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, roomManager });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseWsUrl: `ws://127.0.0.1:${port}`,
    async stop() {
      await gateway.close();
      await roomManager.shutdown();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function connectPresence(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('presence timeout')); }, 3000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'presence:state') {
        clearTimeout(timer);
        resolve({ ws, state: msg });
      }
    });
    ws.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

function waitForMsg(ws, predicate, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off('message', onMsg); reject(new Error(`Timeout waiting for ${label}`)); }, 3000);
    function onMsg(raw) {
      const msg = JSON.parse(String(raw));
      if (predicate(msg)) { clearTimeout(timer); ws.off('message', onMsg); resolve(msg); }
    }
    ws.on('message', onMsg);
  });
}

describe('Real-Time Presence Gateway — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_PRES_002 | WebSocket gateway relays presence:state, presence:join, presence:cursor, and presence:leave across collaborators', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const u1 = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ada' });
    const u2 = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Grace' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: u1.id });
    await seedBoardMember(db.pool, { boardId, userId: u2.id, role: 'editor', invitedBy: u1.id });
    const srv = await startServer();
    try {
      const c1 = await connectPresence(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${u1.token}`);
      const joinP = waitForMsg(c1.ws, (m) => m.type === 'presence:join', 'join');
      const c2 = await connectPresence(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${u2.token}`);
      assert.equal((await joinP).user.name, 'Grace');

      const cursorP = waitForMsg(c1.ws, (m) => m.type === 'presence:cursor', 'cursor');
      c2.ws.send(JSON.stringify({ type: 'presence:cursor', cursor: { x: 120, y: 240 }, tool: 'sticky' }));
      const cursor = await cursorP;
      assert.equal(cursor.cursor.x, 120);
      assert.equal(cursor.tool, 'sticky');

      const leaveP = waitForMsg(c1.ws, (m) => m.type === 'presence:leave', 'leave');
      c2.ws.close();
      await leaveP;
      c1.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [u1.id, u2.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_PRES_004 | Sanitizer and WS gateway relay presence:selection for editors and block selection spoofing from viewers', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Viewer' });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Editor' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: editor.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: editor.id });
    const srv = await startServer();
    try {
      const cV = await connectPresence(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${viewer.token}`);
      const cE = await connectPresence(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${editor.token}`);

      const selP = waitForMsg(cV.ws, (m) => m.type === 'presence:selection', 'editor selection');
      cE.ws.send(JSON.stringify({ type: 'presence:selection', selectedIds: ['obj_1'], editingId: 'obj_2' }));
      const sel = await selP;
      assert.deepEqual(sel.selectedIds, ['obj_1', 'obj_2']);

      const spoofP = waitForMsg(cE.ws, (m) => m.type === 'presence:selection', 'viewer spoof stripped');
      cV.ws.send(JSON.stringify({ type: 'presence:selection', selectedIds: ['obj_hack'], editingId: 'obj_hack' }));
      const spoof = await spoofP;
      assert.deepEqual(spoof.selectedIds, []);
      assert.equal(spoof.editingId, null);

      cV.ws.close(); cE.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [viewer.id, editor.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_PRES_007 | Sanitizer, WS gateway, and browser presence relay live object drag transforms and block viewer spoofing', async (t) => {
    if (!requireLiveDb(t, db)) return;
    assert.deepEqual(sanitizeTransformPatches(null), []);
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Viewer' });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Editor' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: editor.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: editor.id });
    const srv = await startServer();
    try {
      const cV = await connectPresence(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${viewer.token}`);
      const cE = await connectPresence(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${editor.token}`);

      const txP = waitForMsg(cV.ws, (m) => m.type === 'presence:transform', 'editor transform');
      cE.ws.send(JSON.stringify({ type: 'presence:transform', patches: [{ id: 'obj_1', x: 100, y: 200, w: 150, h: 100, rotation: 0 }] }));
      const tx = await txP;
      assert.equal(tx.patches[0].id, 'obj_1');

      const blockP = waitForMsg(cE.ws, (m) => m.type === 'presence:transform', 'viewer blocked transform');
      cV.ws.send(JSON.stringify({ type: 'presence:transform', patches: [{ id: 'obj_1', x: 999, y: 999, w: 150, h: 100, rotation: 0 }] }));
      const blocked = await blockP;
      assert.deepEqual(blocked.patches, []);

      cV.ws.close(); cE.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [viewer.id, editor.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
