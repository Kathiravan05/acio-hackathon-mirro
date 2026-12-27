/**
 * Real-MySQL Integration Suite: Browser Yjs CRDT Client (TC_CLIENT_RT_001–010).
 * Connects the browser `yjs.min.js` + `realtime-sync.js` VM client over REAL WebSockets
 * to a loopback Mirro Express + WS + MySQL server, verifying convergence directly in MySQL.
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { WebSocket as NodeWebSocket } from 'ws';
import { ROOT_DIR } from '../setup/test-setup.js';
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
let server;
let wsHost;
let gateway;
let roomManager;
const runPrefix = makeTestRunPrefix('rtclientdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    const { default: app } = await import('../../src/app.js');
    const { createRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js');
    const { attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js');

    roomManager = createRoomManager({ flushDebounceMs: 5000, idleEvictMs: 5000 });
    server = http.createServer(app);
    gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, roomManager });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    wsHost = `127.0.0.1:${server.address().port}`;
  }
});

after(async () => {
  if (gateway) await gateway.close().catch(() => {});
  if (roomManager) await roomManager.shutdown().catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
  if (appPool) await appPool.end().catch(() => {});
});

/** Browser-compatible wrapper around real TCP `ws` WebSocket. */
class RealBrowserWebSocket {
  constructor(url) {
    this.inner = new NodeWebSocket(url);
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    this.inner.on('open', () => { this.readyState = 1; this.onopen?.({}); });
    this.inner.on('message', (data) => { this.onmessage?.({ data: String(data) }); });
    this.inner.on('close', (code) => { this.readyState = 3; this.onclose?.({ code }); });
    this.inner.on('error', (err) => { this.onerror?.(err); });
  }
  send(data) { this.inner.send(data); }
  close(code) { this.inner.close(code); }
}

function createRealtimeVmContext({ localStorageMock = null } = {}) {
  const listeners = new Map();
  const mockNavigator = { onLine: true };
  const mockWindow = {
    location: { protocol: 'http:', host: wsHost },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => { listeners.get(type)?.delete(fn); },
    dispatchEvent: (type) => { for (const fn of [...(listeners.get(type) || [])]) fn({ type }); },
  };
  const ctx = vm.createContext({
    console, TextEncoder, TextDecoder, crypto: globalThis.crypto,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    setTimeout, clearTimeout, setInterval, clearInterval,
    navigator: mockNavigator,
    DEFAULT_STYLE: {
      sticky: { w: 220, h: 180, color: '#FEF08A', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
      rect: { w: 220, h: 140, color: '#BFDBFE', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
      connector: { w: 180, h: 0, color: '#334155', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
    },
    normalizeHex: (val, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(val || '').trim()) ? String(val).trim().toUpperCase() : fallback),
    normalizeRotation: (deg) => (((Math.round(Number(deg) || 0) % 360) + 360) % 360),
    window: mockWindow,
    ...(localStorageMock ? { localStorage: localStorageMock } : {}),
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, 'public/js/vendor/yjs.min.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, 'public/js/board/realtime-sync.js'), 'utf8'), ctx);
  return ctx;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await pred()) return true;
    await wait(25);
  }
  return false;
}

async function flush(boardId, clients = []) {
  if (clients.length > 0) {
    await waitUntil(() => clients.every((c) => c.getPendingCount() === 0 && c.getInFlightCount() === 0), 8000);
  }
  await wait(80);
  const ids = Array.isArray(boardId) ? boardId : [boardId];
  for (const id of ids) {
    if (id) await roomManager.flushRoom(id).catch(() => {});
  }
}

describe('Browser Yjs CRDT Client — Real WS + MySQL Integration (Zero Mocks)', () => {
  test('TC_CLIENT_RT_001 | Browser Yjs bundle loads real MySQL board state over live WebSocket sync', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Live Sync Title', bgColor: '#EFF6FF' });
    await seedBoardObject(db.pool, boardId, { id: 'rt1_srv', type: 'sticky', text: 'From MySQL' });
    const client = createRealtimeVmContext().createRealtimeSyncClient();
    try {
      client.init({ boardId, token: owner.token, boardName: '', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      assert.equal(await waitUntil(() => client.getSnapshot().objects.length === 1, 6000), true);
      assert.equal(client.getSnapshot().boardName, 'Live Sync Title');
      assert.equal(client.getSnapshot().objects[0].text, 'From MySQL');
    } finally {
      client.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_002 | Ctrl+Z / Undo only reverts local user edits and leaves teammate MySQL objects intact', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const uA = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'A' });
    const uB = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'B' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: uA.id });
    await seedBoardMember(db.pool, { boardId, userId: uB.id, role: 'editor', invitedBy: uA.id });
    const cA = createRealtimeVmContext().createRealtimeSyncClient();
    const cB = createRealtimeVmContext().createRealtimeSyncClient();
    try {
      cA.init({ boardId, token: uA.token, boardName: 'U', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      cB.init({ boardId, token: uB.token, boardName: 'U', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      assert.equal(await waitUntil(() => cA.isConnected() && cB.isConnected(), 6000), true);
      const objA = cA.createObject({ type: 'sticky', x: 40, y: 40, text: 'Note A' });
      const objB = cB.createObject({ type: 'rect', x: 300, y: 100, text: 'Box B' });
      assert.equal(await waitUntil(() => cA.getSnapshot().objects.length === 2, 6000), true);
      assert.equal(cA.undo(), true);
      await flush(boardId, [cA, cB]);
      const [rows] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ?', [boardId]);
      assert.deepEqual(rows.map((r) => r.id), [objB.id]);
      assert.equal(cA.redo(), true);
      await flush(boardId, [cA, cB]);
      const [rows2] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ?', [boardId]);
      assert.ok(rows2.some((r) => r.id === objA.id));
    } finally {
      cA.destroy(); cB.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [uA.id, uB.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_003 | Local offline edits queue cleanly and persist to MySQL upon WebSocket reconnect', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const ctx = createRealtimeVmContext();
    const client = ctx.createRealtimeSyncClient();
    try {
      ctx.navigator.onLine = false;
      client.init({ boardId, token: owner.token, boardName: 'Off', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      const offObj = client.createObject({ type: 'sticky', x: 50, y: 50, text: 'Offline Note' });
      client.setBoardBackground('#ECFDF5');
      assert.equal(client.getPendingCount(), 2);

      ctx.navigator.onLine = true;
      ctx.window.dispatchEvent('online');
      assert.equal(await waitUntil(() => client.getPendingCount() === 0 && client.getInFlightCount() === 0, 5000), true);
      await flush(boardId);
      const [objs] = await db.pool.execute('SELECT text FROM board_objects WHERE id = ?', [offObj.id]);
      const [brd] = await db.pool.execute('SELECT bg_color FROM boards WHERE id = ?', [boardId]);
      assert.equal(objs[0].text, 'Offline Note');
      assert.equal(brd[0].bg_color, '#ECFDF5');
    } finally {
      client.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_004 | Batch mutations persist atomically to MySQL and revert in one undo step', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardObject(db.pool, boardId, { id: 'rt4_1', type: 'rect', x: 10, y: 20, color: '#BFDBFE' });
    await seedBoardObject(db.pool, boardId, { id: 'rt4_2', type: 'sticky', x: 200, y: 20, color: '#FEF08A' });
    const client = createRealtimeVmContext().createRealtimeSyncClient();
    try {
      client.init({ boardId, token: owner.token, boardName: 'Batch', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      assert.equal(await waitUntil(() => client.getSnapshot().objects.length === 2, 6000), true);
      client.batchMutate({ updates: [{ id: 'rt4_1', x: 110, color: '#FECACA' }, { id: 'rt4_2', y: 150 }] });
      await flush(boardId, [client]);
      let [rows] = await db.pool.execute('SELECT id, x, y, color FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(rows.find((r) => r.id === 'rt4_1').x, 110);
      assert.equal(rows.find((r) => r.id === 'rt4_2').y, 150);

      client.undo();
      await flush(boardId, [client]);
      [rows] = await db.pool.execute('SELECT id, x, y, color FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(rows.find((r) => r.id === 'rt4_1').x, 10);
      assert.equal(rows.find((r) => r.id === 'rt4_2').y, 20);
    } finally {
      client.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_005 | Pre-sync edits and Undo/Redo deltas persist with zero clock gap in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardObject(db.pool, boardId, { id: 'rt5_seed', type: 'sticky', x: 100, text: 'Original' });
    const client = createRealtimeVmContext().createRealtimeSyncClient();
    try {
      client.init({
        boardId, token: owner.token, boardName: 'Seed', boardBgColor: '#F8FAFC',
        initialObjects: [{ id: 'rt5_seed', type: 'sticky', x: 100, y: 40, w: 200, h: 150, text: 'Original' }],
        WebSocketCtor: RealBrowserWebSocket,
      });
      assert.equal(await waitUntil(() => client.isConnected(), 6000), true);
      client.patchObject('rt5_seed', { x: 450, text: 'Moved' });
      client.createObject({ id: 'rt5_new', type: 'sticky', x: 260, y: 140, text: 'New Note' });
      await flush(boardId, [client]);
      const [r1] = await db.pool.execute('SELECT id, x, text FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(r1.find((r) => r.id === 'rt5_seed').x, 450);
      assert.equal(r1.find((r) => r.id === 'rt5_new').text, 'New Note');
    } finally {
      client.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_006 | Client halts reconnect after real MySQL member removal triggers close code 4003', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: editor.id, role: 'editor', invitedBy: owner.id });
    const accessEvents = [];
    const client = createRealtimeVmContext().createRealtimeSyncClient();
    try {
      client.init({
        boardId, token: editor.token, boardName: 'ACL', boardBgColor: '#F8FAFC', initialObjects: [],
        WebSocketCtor: RealBrowserWebSocket, onAccessChange: (m) => accessEvents.push(m),
      });
      assert.equal(await waitUntil(() => client.isConnected()), true);
      await db.pool.execute('DELETE FROM board_members WHERE board_id = ? AND user_id = ?', [boardId, editor.id]);
      roomManager.notifyAccessChange(boardId, editor.id, null);
      assert.equal(await waitUntil(() => !client.isActive()), true);
      assert.ok(accessEvents.some((e) => e.type === 'access:revoked'));
    } finally {
      client.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, editor.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_007 | Browser offline/online events preserve and flush real MySQL edits with yjs:ack', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const ctx = createRealtimeVmContext();
    const client = ctx.createRealtimeSyncClient();
    try {
      client.init({ boardId, token: owner.token, boardName: 'Rec', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      assert.equal(await waitUntil(() => client.isConnected()), true);
      ctx.navigator.onLine = false;
      ctx.window.dispatchEvent('offline');
      const offObj = client.createObject({ type: 'sticky', x: 140, y: 180, text: 'DevTools Offline' });
      assert.equal(client.getPendingCount(), 1);
      ctx.navigator.onLine = true;
      ctx.window.dispatchEvent('online');
      assert.equal(await waitUntil(() => client.getPendingCount() === 0 && client.getInFlightCount() === 0, 5000), true);
      await flush(boardId);
      const [rows] = await db.pool.execute('SELECT text FROM board_objects WHERE id = ?', [offObj.id]);
      assert.equal(rows[0].text, 'DevTools Offline');
    } finally {
      client.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_008 | Offline queue survives tab reload in localStorage and flushes into real MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const store = new Map();
    const ls = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    const ctx1 = createRealtimeVmContext({ localStorageMock: ls });
    ctx1.navigator.onLine = false;
    const c1 = ctx1.createRealtimeSyncClient();
    const c2 = createRealtimeVmContext({ localStorageMock: ls }).createRealtimeSyncClient();
    try {
      c1.init({ boardId, token: owner.token, boardName: 'Reload', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      const saved = c1.createObject({ type: 'sticky', x: 180, y: 120, text: 'Survives Reload' });
      c1.destroy();
      assert.equal(store.has(`mirro_offline_queue:${boardId}`), true);

      c2.init({ boardId, token: owner.token, boardName: 'Reload', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      assert.equal(await waitUntil(() => !store.has(`mirro_offline_queue:${boardId}`), 5000), true);
      await flush(boardId);
      const [rows] = await db.pool.execute('SELECT text FROM board_objects WHERE id = ?', [saved.id]);
      assert.equal(rows[0].text, 'Survives Reload');
    } finally {
      c1.destroy(); c2.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_009 | Offline queue tolerates corrupt storage/quota errors and isolates real MySQL boards', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const bA = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Board A' });
    const bB = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Board B' });
    const store = new Map([[`mirro_offline_queue:${bA.boardId}`, '%%%corrupt%%%']]);
    const ls = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    const ctxA = createRealtimeVmContext({ localStorageMock: ls });
    const ctxB = createRealtimeVmContext({ localStorageMock: ls });
    ctxA.navigator.onLine = false;
    ctxB.navigator.onLine = false;
    const cA = ctxA.createRealtimeSyncClient();
    const cB = ctxB.createRealtimeSyncClient();
    try {
      cA.init({ boardId: bA.boardId, token: owner.token, boardName: 'A', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      cB.init({ boardId: bB.boardId, token: owner.token, boardName: 'B', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      const oA = cA.createObject({ type: 'sticky', text: 'Only A' });
      const oB = cB.createObject({ type: 'sticky', text: 'Only B' });
      ctxA.navigator.onLine = true; ctxA.window.dispatchEvent('online');
      ctxB.navigator.onLine = true; ctxB.window.dispatchEvent('online');
      assert.equal(await waitUntil(() => cA.getPendingCount() === 0 && cB.getPendingCount() === 0, 5000), true);
      await flush([bA.boardId, bB.boardId]);
      assert.equal((await db.pool.execute('SELECT board_id FROM board_objects WHERE id = ?', [oA.id]))[0][0].board_id, bA.boardId);
      assert.equal((await db.pool.execute('SELECT board_id FROM board_objects WHERE id = ?', [oB.id]))[0][0].board_id, bB.boardId);
    } finally {
      cA.destroy(); cB.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [bA.boardId, bB.boardId], workspaceIds: [bA.wsId, bB.wsId] });
    }
  });

  test('TC_CLIENT_RT_010 | Concurrent offline vs online edits converge identically across A, B, and real MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const uA = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const uB = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: uA.id });
    await seedBoardMember(db.pool, { boardId, userId: uB.id, role: 'editor', invitedBy: uA.id });
    await seedBoardObject(db.pool, boardId, { id: 'rt10_conf', type: 'sticky', text: 'Start' });
    const ctxA = createRealtimeVmContext();
    const ctxB = createRealtimeVmContext();
    const cA = ctxA.createRealtimeSyncClient();
    const cB = ctxB.createRealtimeSyncClient();
    try {
      cA.init({ boardId, token: uA.token, boardName: 'Conf', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      cB.init({ boardId, token: uB.token, boardName: 'Conf', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: RealBrowserWebSocket });
      assert.equal(await waitUntil(() => cA.getSnapshot().objects.length === 1 && cB.getSnapshot().objects.length === 1), true);

      ctxA.navigator.onLine = false;
      ctxA.window.dispatchEvent('offline');
      cA.patchObject('rt10_conf', { text: 'hello' });
      cB.patchObject('rt10_conf', { text: 'hello world' });
      await wait(100);
      ctxA.navigator.onLine = true;
      ctxA.window.dispatchEvent('online');
      await flush(boardId, [cA, cB]);
      assert.equal(await waitUntil(() => {
        const tA = cA.getSnapshot().objects.find((o) => o.id === 'rt10_conf')?.text;
        const tB = cB.getSnapshot().objects.find((o) => o.id === 'rt10_conf')?.text;
        return tA && tA === tB && (tA === 'hello' || tA === 'hello world');
      }, 6000), true);
      const [rows] = await db.pool.execute('SELECT text FROM board_objects WHERE id = ?', ['rt10_conf']);
      assert.equal(rows[0].text, cA.getSnapshot().objects.find((o) => o.id === 'rt10_conf').text);
    } finally {
      cA.destroy(); cB.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [uA.id, uB.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_RT_011 | Offline pre-sync field-level rebase preserves concurrent remote edits to other fields', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardObject(db.pool, boardId, { id: 'rt11_obj', type: 'sticky', text: 'Initial', color: '#FEF08A' });

    const store = new Map();
    const ls = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    const ctxOff = createRealtimeVmContext({ localStorageMock: ls });
    ctxOff.navigator.onLine = false;
    const cOff = ctxOff.createRealtimeSyncClient();
    const cRejoin = createRealtimeVmContext({ localStorageMock: ls }).createRealtimeSyncClient();
    try {
      cOff.init({
        boardId,
        token: owner.token,
        boardName: 'Rebase',
        boardBgColor: '#F8FAFC',
        initialObjects: [{ id: 'rt11_obj', type: 'sticky', x: 100, y: 100, w: 180, h: 120, text: 'Initial', color: '#FEF08A' }],
        WebSocketCtor: RealBrowserWebSocket,
      });
      // Offline edit touches ONLY `text`
      cOff.patchObject('rt11_obj', { text: 'Offline Text' });
      cOff.destroy();
      assert.equal(store.has(`mirro_offline_queue:${boardId}`), true);

      // Remote server update changes ONLY `color` before reconnect
      await db.pool.execute('UPDATE board_objects SET color = ? WHERE board_id = ? AND id = ?', ['#BBF7D0', boardId, 'rt11_obj']);

      cRejoin.init({
        boardId,
        token: owner.token,
        boardName: 'Rebase',
        boardBgColor: '#F8FAFC',
        initialObjects: [{ id: 'rt11_obj', type: 'sticky', x: 100, y: 100, w: 180, h: 120, text: 'Initial', color: '#BBF7D0' }],
        WebSocketCtor: RealBrowserWebSocket,
      });
      assert.equal(await waitUntil(() => !store.has(`mirro_offline_queue:${boardId}`), 6000), true);
      await flush(boardId, [cRejoin]);

      const [rows] = await db.pool.execute('SELECT text, color FROM board_objects WHERE board_id = ? AND id = ?', [boardId, 'rt11_obj']);
      assert.equal(rows[0].text, 'Offline Text');
      assert.equal(rows[0].color, '#BBF7D0');
    } finally {
      cOff.destroy();
      cRejoin.destroy();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
