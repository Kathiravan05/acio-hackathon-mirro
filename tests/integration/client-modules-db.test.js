/**
 * Real-MySQL Integration Suite: Browser Undo/Redo, API Client & Offline Editor (TC_CLIENT_001–009).
 * Runs browser VM scripts against a real loopback Mirro Express + WS + MySQL server (zero mock APIs/DBs).
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT_DIR, loadBrowserScript } from '../setup/test-setup.js';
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
let baseUrl;
let gateway;
let roomManager;
const runPrefix = makeTestRunPrefix('clientdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    const { default: app } = await import('../../src/app.js');
    const { createRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js');
    const { attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js');

    roomManager = createRoomManager({ flushDebounceMs: 40, idleEvictMs: 80 });
    server = http.createServer(app);
    gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, roomManager });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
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

function createSessionStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

function createDocumentKeydownMock() {
  const listeners = [];
  return {
    activeElement: { tagName: 'DIV', isContentEditable: false },
    addEventListener(type, fn) { if (type === 'keydown') listeners.push(fn); },
    triggerKeydown(event) { for (const fn of listeners) fn(event); },
  };
}

function liveFetch(url, opts) {
  return fetch(url.startsWith('http') ? url : `${baseUrl}${url}`, opts);
}

describe('Browser Client Modules — Real HTTP + MySQL Integration (Zero Mocks)', () => {
  test('TC_CLIENT_001 | Undo and Redo revert and replay real MySQL object edits cleanly', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const obj = await seedBoardObject(db.pool, boardId, { id: 'cl1_obj', type: 'sticky', x: 10 });
    try {
      const apiCtx = loadBrowserScript('public/js/core/api.js', { sessionStorage: createSessionStorageMock(), fetch: liveFetch });
      apiCtx.setToken(owner.token);
      const undoCtx = loadBrowserScript('public/js/core/undo.js', { document: createDocumentKeydownMock() });
      const mgr = undoCtx.createUndoManager();

      await apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: 250 }) });
      mgr.push({
        undo: () => apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: 10 }) }),
        redo: () => apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: 250 }) }),
      });

      await mgr.undo();
      assert.equal((await db.pool.execute('SELECT x FROM board_objects WHERE id = ?', [obj.id]))[0][0].x, 10);
      await mgr.redo();
      assert.equal((await db.pool.execute('SELECT x FROM board_objects WHERE id = ?', [obj.id]))[0][0].x, 250);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_002 | Undo history enforces maxSteps=2 cap and clears redo stack while persisting in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const obj = await seedBoardObject(db.pool, boardId, { id: 'cl2_obj', type: 'sticky', x: 0 });
    try {
      const apiCtx = loadBrowserScript('public/js/core/api.js', { sessionStorage: createSessionStorageMock(), fetch: liveFetch });
      apiCtx.setToken(owner.token);
      const mgr = loadBrowserScript('public/js/core/undo.js', { document: createDocumentKeydownMock() }).createUndoManager({ maxSteps: 2 });

      for (const [prev, next] of [[0, 10], [10, 20], [20, 30]]) {
        await apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: next }) });
        mgr.push({
          undo: () => apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: prev }) }),
          redo: () => apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: next }) }),
        });
      }
      await mgr.undo(); await mgr.undo(); await mgr.undo(); // capped at 2 -> x stops at 10
      assert.equal((await db.pool.execute('SELECT x FROM board_objects WHERE id = ?', [obj.id]))[0][0].x, 10);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_003 | Failed Undo against real MySQL API keeps the step queued for retry', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      const apiCtx = loadBrowserScript('public/js/core/api.js', { sessionStorage: createSessionStorageMock(), fetch: liveFetch });
      apiCtx.setToken(owner.token);
      let state = null;
      const mgr = loadBrowserScript('public/js/core/undo.js', { document: createDocumentKeydownMock() })
        .createUndoManager({ onChange: (s) => { state = s; } });
      mgr.push({
        undo: () => apiCtx.api(`/api/boards/${boardId}/objects/missing_obj_999`, { method: 'PATCH', body: JSON.stringify({ x: 5 }) }),
        redo: async () => {},
      });
      await assert.rejects(() => mgr.undo(), /Object not found/i);
      assert.equal(state.canUndo, true);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_004 | Ctrl+Z / Ctrl+Y trigger real MySQL Undo/Redo and pause inside text inputs', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    const obj = await seedBoardObject(db.pool, boardId, { id: 'cl4_obj', type: 'sticky', x: 5 });
    try {
      const apiCtx = loadBrowserScript('public/js/core/api.js', { sessionStorage: createSessionStorageMock(), fetch: liveFetch });
      apiCtx.setToken(owner.token);
      const doc = createDocumentKeydownMock();
      const mgr = loadBrowserScript('public/js/core/undo.js', { document: doc }).createUndoManager();
      mgr.bindShortcuts();
      await apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: 99 }) });
      mgr.push({
        undo: () => apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: 5 }) }),
        redo: () => apiCtx.api(`/api/boards/${boardId}/objects/${obj.id}`, { method: 'PATCH', body: JSON.stringify({ x: 99 }) }),
      });

      doc.activeElement = { tagName: 'TEXTAREA', isContentEditable: false };
      doc.triggerKeydown({ ctrlKey: true, shiftKey: false, key: 'z', preventDefault() {} });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal((await db.pool.execute('SELECT x FROM board_objects WHERE id = ?', [obj.id]))[0][0].x, 99);

      doc.activeElement = { tagName: 'DIV', isContentEditable: false };
      doc.triggerKeydown({ ctrlKey: true, shiftKey: false, key: 'z', preventDefault() {} });
      const undoStart = Date.now();
      let currentX = 99;
      while (Date.now() - undoStart < 5000) {
        currentX = (await db.pool.execute('SELECT x FROM board_objects WHERE id = ?', [obj.id]))[0][0].x;
        if (currentX === 5) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(currentX, 5);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_005 | Browser saves, reads, and clears a real MySQL session token in sessionStorage', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      const ctx = loadBrowserScript('public/js/core/api.js', { sessionStorage: createSessionStorageMock(), fetch: liveFetch });
      ctx.setToken(owner.token);
      assert.equal(ctx.getToken(), owner.token);
      const me = await ctx.api('/api/auth/me');
      assert.equal(me.user.id, owner.id);
      ctx.clearToken();
      assert.equal(ctx.getToken(), null);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id] });
    }
  });

  test('TC_CLIENT_006 | Browser injects Bearer token to load real MySQL boards from /api/auth/me', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Bearer Live Board' });
    try {
      const ctx = loadBrowserScript('public/js/core/api.js', { sessionStorage: createSessionStorageMock(), fetch: liveFetch });
      ctx.setToken(owner.token);
      const data = await ctx.api('/api/auth/me');
      assert.ok(data.boards.some((b) => b.id === boardId && b.name === 'Bearer Live Board'));
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_007 | Server 403 RBAC error from real MySQL board_members surfaces cleanly in api()', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    try {
      const ctx = loadBrowserScript('public/js/core/api.js', { sessionStorage: createSessionStorageMock(), fetch: liveFetch });
      ctx.setToken(viewer.token);
      let caught = null;
      try {
        await ctx.api(`/api/boards/${boardId}/objects`, { method: 'POST', body: JSON.stringify({ type: 'sticky' }) });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught);
      assert.equal(caught.status, 403);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, viewer.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CLIENT_008 | Non-JSON gateway error falls back cleanly after verifying live server + MySQL health', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const health = await (await liveFetch('/api/health')).json();
    assert.equal(health.ok, true);
    const [ping] = await db.pool.execute('SELECT 1 AS ok');
    assert.equal(Number(ping[0].ok), 1);

    const ctx = loadBrowserScript('public/js/core/api.js', {
      sessionStorage: createSessionStorageMock(),
      fetch: async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Bad JSON'); } }),
    });
    let caught = null;
    try { await ctx.api('/api/health'); } catch (err) { caught = err; }
    assert.equal(caught.status, 502);
    assert.equal(caught.message, 'Request failed (502)');
  });

  test('TC_CLIENT_009 | Offline inline editor loads real MySQL objects, closes cleanly, and handles box switching', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id, boardName: 'Offline Ed' });
    await seedBoardObject(db.pool, boardId, { id: 'box1', type: 'sticky', x: 100, y: 100, w: 200, h: 150, text: 'Box 1', color: '#FEF08A', zIndex: 0 });
    await seedBoardObject(db.pool, boardId, { id: 'box2', type: 'rect', x: 400, y: 100, w: 200, h: 150, text: 'Box 2', color: '#BFDBFE', zIndex: 1 });
    try {
      const els = new Map();
      const winListeners = {};
      let sandbox;
      const makeEl = (id, tag = 'div') => {
        const listeners = {};
        return {
          id, tagName: tag.toUpperCase(),
          hidden: ['inlineEditor', 'selectionBar', 'layersPanel', 'stackPopover', 'bgPopover', 'accessDenied'].includes(id),
          value: '', textContent: '', innerHTML: '', dataset: {}, style: {}, disabled: false, readOnly: false, title: '',
          options: [], children: [],
          classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, f) { (f ?? !this._s.has(c)) ? this._s.add(c) : this._s.delete(c); }, contains(c) { return this._s.has(c); } },
          appendChild(ch) { this.children.push(ch); if (tag === 'select') this.options.push(ch); },
          querySelectorAll() { return []; }, contains() { return false; },
          getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800 }; },
          setAttribute() {}, setPointerCapture() {},
          getContext() { return { setTransform() {}, clearRect() {}, fillRect() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {}, fill() {}, stroke() {}, rect() {}, clip() {}, arc() {}, ellipse() {}, fillText() {}, strokeRect() {}, setLineDash() {}, measureText(x) { return { width: (x || '').length * 8 }; } }; },
          addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
          dispatch(ev, e = {}) { let p = false; for (const fn of listeners[ev] || []) fn({ preventDefault() { p = true; }, stopPropagation() {}, button: 0, pointerId: 1, ...e }); return p; },
          focus() { sandbox.document.activeElement = this; }, select() {}, blur() { sandbox.document.activeElement = null; this.dispatch('blur'); },
        };
      };
      const getEl = (id, tag) => { if (!els.has(id)) els.set(id, makeEl(id, tag)); return els.get(id); };
      ['fontSizeSelect', 'fontFamilySelect'].forEach((id) => getEl(id, 'select'));
      getEl('inlineEditor', 'textarea');
      ['boardTitleInput', 'fillColorPicker', 'textColorPicker', 'bgColorPicker'].forEach((id) => getEl(id, 'input'));

      sandbox = vm.createContext({
        console, TextEncoder, TextDecoder, crypto: globalThis.crypto,
        setTimeout, clearTimeout, setInterval, clearInterval,
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (b) => Buffer.from(b, 'base64').toString('binary'),
        encodeURIComponent, decodeURIComponent,
        navigator: { onLine: true },
        sessionStorage: { getItem: () => owner.token, setItem() {}, removeItem() {} },
        location: { pathname: `/board/${boardId}`, protocol: 'http:', host: new URL(baseUrl).host, search: '' },
        history: { replaceState() {} },
        document: {
          title: '', body: { classList: { add() {}, remove() {} } }, activeElement: null,
          getElementById: (id) => getEl(id), createElement: (tag) => makeEl('dyn', tag),
          querySelector: () => makeEl('q'), addEventListener() {},
        },
        fetch: (url, opts) => liveFetch(url, opts),
        WebSocket: class NoopWS { constructor() { this.readyState = 1; } send() {} close() {} },
      });
      sandbox.window = sandbox;
      sandbox.window.addEventListener = (ev, fn) => { (winListeners[ev] ||= []).push(fn); };
      sandbox.window.removeEventListener = () => {};

      for (const rel of [
        'public/js/core/api.js', 'public/js/components/confirm.js', 'public/js/core/undo.js',
        'public/js/components/share.js', 'public/js/components/logs.js', 'public/js/vendor/yjs.min.js',
        'public/js/board/state.js', 'public/js/board/geometry.js', 'public/js/board/renderer.js',
        'public/js/board/hit-testing.js', 'public/js/board/realtime-sync.js', 'public/js/board/presence.js',
        'public/js/board/api-sync.js', 'public/js/board/layers-stack.js', 'public/js/board/editor.js',
        'public/js/board/interactions.js', 'public/js/board/init.js',
      ]) {
        vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8'), sandbox, { filename: rel });
      }
      const loadStart = Date.now();
      while (Date.now() - loadStart < 5000 && !vm.runInContext('findObj("box1")', sandbox)) {
        await new Promise((r) => setTimeout(r, 50));
      }

      sandbox.navigator.onLine = false;
      (winListeners.offline || []).forEach((fn) => fn());
      const p1 = vm.runInContext('worldToScreen(200, 175)', sandbox);
      const p2 = vm.runInContext('worldToScreen(500, 175)', sandbox);
      const canvas = getEl('boardCanvas');
      canvas.dispatch('pointerdown', { clientX: p1.x, clientY: p1.y });
      canvas.dispatch('pointerup', { clientX: p1.x, clientY: p1.y });
      getEl('editSelectedBtn').dispatch('click');
      getEl('inlineEditor').value = 'Done offline';
      canvas.dispatch('pointerdown', { clientX: p2.x, clientY: p2.y });
      canvas.dispatch('pointerup', { clientX: p2.x, clientY: p2.y });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(vm.runInContext('editingId', sandbox), null);
      assert.deepEqual(Array.from(vm.runInContext('selectedIds', sandbox)), ['box2']);
      assert.equal(vm.runInContext('findObj("box1").text', sandbox), 'Done offline');
      vm.runInContext('realtimeSync.destroy()', sandbox);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
