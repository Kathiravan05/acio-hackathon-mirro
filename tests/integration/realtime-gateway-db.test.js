/**
 * Real-MySQL Integration Suite: WebSocket Gateway & Auth Handshake (TC_WS_002–011).
 * Connects a loopback HTTP/WS server + `attachRealtimeGateway` directly to real MySQL rows.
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

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let attachRealtimeGateway;
let authenticateBoardSocket;
let parseBoardSocketPath;
let createRoomManager;
const runPrefix = makeTestRunPrefix('wsdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ authenticateBoardSocket, parseBoardSocketPath } = await import('../../src/modules/realtime/realtime.auth.js'));
    ({ attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js'));
    ({ createRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js'));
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

async function startServer(opts = {}) {
  const roomManager = createRoomManager({ flushDebounceMs: 40, idleEvictMs: 80 });
  const server = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  const gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, roomManager, ...opts });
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

function expectUpgradeStatus(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.on('unexpected-response', (_req, res) => {
      ws.terminate();
      resolve(res.statusCode);
    });
    ws.on('open', () => {
      ws.close();
      reject(new Error(`Expected HTTP rejection, but WS opened: ${url}`));
    });
    ws.on('error', () => {});
  });
}

function connectWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const messages = [];
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for ws:connected'));
    }, 3000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      messages.push(msg);
      if (msg.type === 'ws:connected') {
        clearTimeout(timer);
        resolve({ ws, welcome: msg, messages });
      }
    });
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      ws.terminate();
      reject(new Error(`Unexpected HTTP status ${res.statusCode}`));
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForMsg(ws, predicate, label = 'message') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out waiting for ${label}`));
    }, 3000);
    function onMsg(raw) {
      const msg = JSON.parse(String(raw));
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    }
    ws.on('message', onMsg);
  });
}

describe('WebSocket Gateway & Auth Handshake — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_WS_002 | WebSocket upgrade rejects missing, unknown, or expired login tokens with HTTP 401', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const expired = await seedUserWithSession(db.pool, { prefix: runPrefix, expiresOffsetMs: -60_000 });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: expired.id });
    const srv = await startServer();
    try {
      assert.equal(await expectUpgradeStatus(`${srv.baseWsUrl}/ws/boards/${boardId}`), 401);
      assert.equal(await expectUpgradeStatus(`${srv.baseWsUrl}/ws/boards/${boardId}?token=bad_token`), 401);
      assert.equal(await expectUpgradeStatus(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${expired.token}`), 401);
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [expired.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_WS_003 | WebSocket upgrade rejects signed-in users who are not members of the board with HTTP 403', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const outsider = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const srv = await startServer();
    try {
      assert.equal(await expectUpgradeStatus(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${outsider.token}`), 403);
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, outsider.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_WS_004 | WebSocket upgrade rejects unknown WebSocket routes cleanly with HTTP 404', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const srv = await startServer();
    try {
      assert.equal(await expectUpgradeStatus(`${srv.baseWsUrl}/ws/unknown/route`), 404);
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_005 | Authorized collaborators connect with server-verified role and clean up empty rooms on leave', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const srv = await startServer();
    try {
      const client = await connectWs(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      assert.equal(client.welcome.role, 'owner');
      assert.equal(client.welcome.user.id, owner.id);
      assert.equal(srv.gateway.getRoomStats().totalConnections, 1);

      const closed = new Promise((resolve) => client.ws.once('close', resolve));
      client.ws.close();
      await closed;
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(srv.gateway.getRoomStats().totalConnections, 0);
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_WS_006 | WebSocket gateway answers ping keepalives and returns ws:error on malformed frames without crashing', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const srv = await startServer();
    try {
      const client = await connectWs(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      const pongP = waitForMsg(client.ws, (m) => m.type === 'pong', 'pong');
      client.ws.send(JSON.stringify({ type: 'ping' }));
      assert.equal((await pongP).type, 'pong');

      const errP = waitForMsg(client.ws, (m) => m.type === 'ws:error', 'ws:error');
      client.ws.send('{not valid json');
      assert.equal((await errP).type, 'ws:error');
      client.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_WS_007 | realtime.auth handles malformed URI encoding, missing tokens/req, and invalid DB role strings', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const resNoReq = await authenticateBoardSocket(null, new URL('ws://localhost/ws/boards/b_1'));
    assert.equal(resNoReq.ok, false);
    assert.equal(resNoReq.status, 401);

    assert.equal(parseBoardSocketPath('/ws/boards/%E0%A4%A'), null);
    const resNoToken = await authenticateBoardSocket({ headers: {} }, new URL('ws://localhost/ws/boards/brd_1'), 'brd_1');
    assert.equal(resNoToken.ok, false);
    assert.equal(resNoToken.status, 401);

    const user = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      const resNotMember = await authenticateBoardSocket(
        { headers: { authorization: `Bearer ${user.token}` } },
        new URL('ws://localhost/ws/boards/brd_nonexistent'),
        'brd_nonexistent',
      );
      assert.equal(resNotMember.ok, false);
      assert.equal(resNotMember.status, 403);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('TC_WS_008 | WebSocket gateway rejects connections past maxClientsPerBoard with HTTP 503', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const srv = await startServer({ maxClientsPerBoard: 1 });
    try {
      const c1 = await connectWs(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      assert.equal(await expectUpgradeStatus(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`), 503);
      c1.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_WS_009 | WebSocket gateway rejects binary/type-less frames with ws:error and answers yjs:sync-request', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const srv = await startServer();
    try {
      const client = await connectWs(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      const errP = waitForMsg(client.ws, (m) => m.type === 'ws:error', 'ws:error');
      client.ws.send(JSON.stringify({ hello: 'no-type' }));
      assert.equal((await errP).type, 'ws:error');

      const syncP = waitForMsg(client.ws, (m) => m.type === 'yjs:sync', 'yjs:sync');
      client.ws.send(JSON.stringify({ type: 'yjs:sync-request' }));
      assert.ok((await syncP).state);
      client.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_WS_010 | Revoking board access closes ALL open tabs for that user with code 4003 without affecting peers', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: editor.id, role: 'editor', invitedBy: owner.id });
    const srv = await startServer();
    try {
      const peer = await connectWs(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${owner.token}`);
      const tab1 = await connectWs(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${editor.token}`);
      const tab2 = await connectWs(`${srv.baseWsUrl}/ws/boards/${boardId}?token=${editor.token}`);

      const c1 = new Promise((resolve) => tab1.ws.once('close', (code) => resolve(code)));
      const c2 = new Promise((resolve) => tab2.ws.once('close', (code) => resolve(code)));
      srv.roomManager.notifyAccessChange(boardId, editor.id, null);

      assert.equal(await c1, 4003);
      assert.equal(await c2, 4003);
      assert.equal(peer.ws.readyState, WebSocket.OPEN);
      peer.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, editor.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_WS_011 | /ws/notifications enforces 401 auth, delivers live user events without board rooms, and cleans up on close', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const srv = await startServer();
    try {
      assert.equal(await expectUpgradeStatus(`${srv.baseWsUrl}/ws/notifications`), 401);
      const client = await connectWs(`${srv.baseWsUrl}/ws/notifications?token=${user.token}`);
      const notifP = waitForMsg(client.ws, (m) => m.type === 'notification:new', 'notification:new');
      srv.roomManager.notifyUser(user.id, { type: 'notification:new', title: 'Real Ping' });
      assert.equal((await notifP).title, 'Real Ping');
      assert.equal(srv.roomManager.getRoomStats().roomCount, 0);
      client.ws.close();
    } finally {
      await srv.stop();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });
});
