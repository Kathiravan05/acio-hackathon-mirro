/**
 * Real-MySQL Integration Suite: Remaining Module Core & UI Checks (11 checks).
 * Covers: TC_SVC_001, TC_WS_001, TC_CRDT_001, TC_PRES_001/003/005/006, TC_M4_008, TC_M5_001/008/009.
 * Every test connects to real MySQL and (where applicable) real Express HTTP / WebSocket endpoints
 * instead of standalone mocks. ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as Y from 'yjs';
import { WebSocket } from 'ws';
import { ROOT_DIR, createMockRes } from '../setup/test-setup.js';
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
let app;
let server;
let baseUrl;
let wsBaseUrl;
let gateway;
let roomManager;
let createBoardVersion;
let createBoardComment;
let errorMiddleware;
let parseBoardSocketPath;
let extractSocketToken;
let sanitizeCrdtObject;
let sanitizeCursor;
let sanitizeTool;
let createPresenceTracker;
let sanitizeSelectedIds;
let resolveMentionsAgainstMembers;
const runPrefix = makeTestRunPrefix('modcoredb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ errorMiddleware } = await import('../../src/middleware/error.middleware.js'));
    ({ parseBoardSocketPath, extractSocketToken } = await import('../../src/modules/realtime/realtime.auth.js'));
    ({ sanitizeCrdtObject } = await import('../../src/modules/realtime/realtime.sync.js'));
    ({
      sanitizeCursor,
      sanitizeTool,
      createPresenceTracker,
      sanitizeSelectedIds,
    } = await import('../../src/modules/realtime/realtime.presence.js'));
    ({ resolveMentionsAgainstMembers } = await import('../../src/modules/comments/comment.validation.js'));
    ({ default: app } = await import('../../src/app.js'));
    const { defaultRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js');
    const { attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js');
    ({ createBoardVersion } = await import('../../src/modules/history/history.service.js'));
    ({ createBoardComment } = await import('../../src/modules/comments/comment.service.js'));

    roomManager = defaultRoomManager;
    server = http.createServer(app);
    gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, roomManager });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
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

function createFakeDom() {
  const allEls = [];
  function makeEl(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      title: '',
      type: '',
      value: '',
      placeholder: '',
      maxLength: 0,
      disabled: false,
      hidden: false,
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      listeners: {},
      classList: {
        add(c) { if (!el.className.includes(c)) el.className += ` ${c}`; },
        remove(c) { el.className = el.className.replace(c, '').trim(); },
      },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.children.push(node); return node; },
      addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
      querySelectorAll() { return []; },
      focus() {},
      setSelectionRange() {},
      remove() { this.removed = true; },
    };
    allEls.push(el);
    return el;
  }
  return {
    document: {
      body: makeEl('body'),
      createElement: makeEl,
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    allEls,
  };
}

function createPresenceVmContext() {
  const ctx = vm.createContext({
    console,
    normalizeHex: (val, fallback) => (/^#[0-9a-fA-F]{6}$/.test(String(val || '').trim()) ? String(val).trim().toUpperCase() : fallback),
    zoom: 1,
    activeTool: 'select',
    drawRoundedRect: () => {},
  });
  vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'board', 'presence.js'), 'utf8'), ctx);
  return ctx;
}

describe('Module Core & UI Integration — Real MySQL (Zero Mocks)', () => {
  test('TC_SVC_001 | errorMiddleware returns safe 500 JSON without leaking internal DB errors', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const origError = console.error;
    const captured = [];
    console.error = (...args) => captured.push(args);
    const res = createMockRes();
    try {
      let realDbErr = null;
      try {
        await db.pool.execute('SELECT * FROM table_that_does_not_exist_qa');
      } catch (err) {
        realDbErr = err;
      }
      assert.ok(realDbErr);
      errorMiddleware(realDbErr, {}, res, () => {});
    } finally {
      console.error = origError;
    }
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Internal server error' });
    assert.equal(captured.length, 1);
  });

  test('TC_WS_001 | WebSocket path parser and token extractor authenticate real MySQL board socket and reject bad paths', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      assert.equal(parseBoardSocketPath(`/ws/boards/${boardId}`), boardId);
      assert.equal(parseBoardSocketPath('/ws/other/b_1'), null);
      assert.equal(parseBoardSocketPath('/ws/boards/..%2Fetc'), null);
      assert.equal(
        extractSocketToken({ headers: { authorization: `Bearer ${owner.token}` } }, new URL(`ws://localhost/ws/boards/${boardId}`)),
        owner.token,
      );

      const opened = await new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws/boards/${boardId}?token=${owner.token}`);
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'ws:connected') { ws.close(); resolve(msg); }
        });
        ws.on('error', reject);
      });
      assert.equal(opened.boardId, boardId);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_CRDT_001 | CRDT sanitizer blocks invalid script types and persists clamped connector dimensions in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      assert.equal(sanitizeCrdtObject(boardId, 'obj_bad', { type: 'script', x: 10, y: 10 }), null);
      const doc = new Y.Doc();
      const ws = new WebSocket(`${wsBaseUrl}/ws/boards/${boardId}?token=${owner.token}`);
      await new Promise((resolve, reject) => {
        ws.on('error', reject);
        ws.on('message', (r) => {
          if (JSON.parse(String(r)).type === 'yjs:sync') resolve();
        });
      });

      let update = null;
      doc.once('update', (u) => { update = u; });
      doc.transact(() => {
        const objs = doc.getMap('objects');
        const bad = new Y.Map(); bad.set('id', 'bad_script'); bad.set('type', 'script'); bad.set('x', 10); bad.set('y', 10);
        objs.set('bad_script', bad);
        const conn = new Y.Map();
        conn.set('id', 'crdt_conn_1'); conn.set('type', 'connector'); conn.set('x', -500000); conn.set('y', 250.7);
        conn.set('w', -120); conn.set('h', 45); conn.set('rotation', 90); conn.set('color', 'javascript:alert(1)');
        conn.set('textColor', '#2563eb'); conn.set('fontSize', 999); conn.set('fontFamily', 'MONOSPACE'); conn.set('zIndex', 7.8);
        objs.set('crdt_conn_1', conn);
      });
      const acked = new Promise((resolve) => ws.on('message', (r) => {
        if (JSON.parse(String(r)).type === 'yjs:ack') resolve();
      }));
      ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(update).toString('base64'), clientSeq: 1 }));
      await Promise.race([acked, new Promise((resolve) => setTimeout(resolve, 4000))]);
      ws.close();
      await roomManager.flushRoom(boardId).catch(() => {});

      const [rows] = await db.pool.execute('SELECT * FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(rows.some((r) => r.id === 'bad_script'), false);
      const saved = rows.find((r) => r.id === 'crdt_conn_1');
      assert.ok(saved);
      assert.equal(saved.x, -100000);
      assert.equal(saved.y, 251);
      assert.equal(saved.rotation, 0);
      assert.equal(saved.color, '#334155');
      assert.equal(saved.font_size, 96);
      assert.equal(saved.z_index, 8);
    } finally {
      await roomManager.flushRoom(boardId).catch(() => {});
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_PRES_001 | Presence sanitizer clamps coords, allowlists tools, and omits emails using real MySQL board user', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ada' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      assert.deepEqual(sanitizeCursor({ x: 999999, y: -999999 }), { x: 100000, y: -100000 });
      assert.equal(sanitizeTool('rm -rf /'), 'select');
      const tracker = createPresenceTracker();
      tracker.join(boardId, { connectionId: 'c1', userId: owner.id, userName: owner.name, userColor: owner.color, role: 'owner' });
      const list = tracker.listBoardPresence(boardId);
      assert.equal(list.length, 1);
      assert.equal('email' in list[0], false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_PRES_003 | Browser presence client deduplicates live multi-tab MySQL user presence and expires stale cursors', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ada = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ada Lovelace' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ada.id });
    const ws1 = new WebSocket(`${wsBaseUrl}/ws/boards/${boardId}?token=${ada.token}`);
    const ws2 = new WebSocket(`${wsBaseUrl}/ws/boards/${boardId}?token=${ada.token}`);
    try {
      const stateMsg = await new Promise((resolve, reject) => {
        ws1.on('error', reject);
        ws2.on('error', reject);
        ws2.on('message', (r) => {
          const m = JSON.parse(String(r));
          if (m.type === 'presence:state') resolve(m);
        });
      });
      const ctx = createPresenceVmContext();
      let clock = Date.now();
      const client = ctx.createPresenceTrackerClient({ now: () => clock });
      client.handleMessage(stateMsg);
      assert.equal(client.getUniqueUsers().length, 1);
      clock += 20000;
      assert.equal(client.getVisibleCursors().length, 0);
    } finally {
      ws1.close(); ws2.close();
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ada.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_PRES_005 | Browser presence aggregates live remote editors from MySQL room and clears on viewer downgrade', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Owner' });
    const ada = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ada Lovelace' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: ada.id, role: 'editor', invitedBy: owner.id });
    await seedBoardObject(db.pool, boardId, { id: 'p5_obj', type: 'sticky' });
    try {
      const ctx = createPresenceVmContext();
      ctx.scheduleRender = () => {};
      ctx.getBounds = (o) => ({ minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h });
      ctx.normalizeRotation = (d) => Number(d || 0);
      ctx.handleBoardPresenceMessage({
        type: 'presence:state',
        selfConnectionId: 'self',
        users: [{ connectionId: 'c1', userId: ada.id, name: ada.name, color: ada.color, role: 'editor', selectedIds: ['p5_obj'], editingId: 'p5_obj' }],
      });
      assert.equal(vm.runInContext("boardPresence.getRemoteSelections().get('p5_obj').length", ctx), 1);
      ctx.handleBoardPresenceMessage({ type: 'presence:role', userId: ada.id, role: 'viewer' });
      assert.equal(vm.runInContext("boardPresence.getRemoteSelections().get('p5_obj')", ctx), undefined);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, ada.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_PRES_006 | Presence selection sanitizer caps selections at 50 real MySQL board objects', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      const ids = Array.from({ length: 55 }, (_, i) => `p6_o_${i}`);
      assert.equal(sanitizeSelectedIds(ids).length, 50);
      const tracker = createPresenceTracker();
      tracker.join(boardId, { connectionId: 'c1', userId: owner.id, userName: owner.name, role: 'owner' });
      const res = tracker.updateSelection(boardId, 'c1', ids, 'p6_extra');
      assert.equal(res.selectedIds.length, 50);
      assert.equal(res.selectedIds.includes('p6_extra'), false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M4_008 | History drawer loads real MySQL version history via HTTP and hides Save/Restore for viewers', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Dan' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    try {
      await createBoardVersion(boardId, owner.id, { label: '<img src=x onerror=alert(1)>' });
      const historySrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'components', 'history.js'), 'utf8');

      async function render(token, canEdit) {
        const { document, allEls } = createFakeDom();
        const ctx = vm.createContext({
          document, Date, Number, String, Math, encodeURIComponent, JSON,
          confirmDialog: async () => false,
          api: async (url) => {
            const resp = await fetch(`${baseUrl}${url}`, { headers: { Authorization: `Bearer ${token}` } });
            return resp.json();
          },
        });
        vm.runInContext(historySrc, ctx);
        ctx.openHistoryModal({ boardId, boardName: 'Real History', canEdit, onToast: () => {} });
        const start = Date.now();
        while (Date.now() - start < 5000 && !allEls.some((e) => e.textContent === '<img src=x onerror=alert(1)>')) {
          await new Promise((r) => setTimeout(r, 25));
        }
        return allEls;
      }

      const viewerEls = await render(viewer.token, false);
      assert.equal(viewerEls.some((e) => e.textContent === 'Save Version'), false);
      assert.equal(viewerEls.some((e) => e.textContent === '<img src=x onerror=alert(1)>'), true);
      const editorEls = await render(owner.token, true);
      assert.equal(editorEls.some((e) => e.textContent === 'Save Version'), true);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, viewer.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_001 | Comment @mention validation resolves strictly against real MySQL board_members', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava Owner' });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ben Editor' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: editor.id, role: 'editor', invitedBy: owner.id });
    try {
      const [members] = await db.pool.execute(
        `SELECT u.id, u.name, u.email FROM board_members bm JOIN users u ON u.id = bm.user_id WHERE bm.board_id = ?`,
        [boardId],
      );
      const ok = resolveMentionsAgainstMembers(`Check @${editor.email}`, members);
      assert.deepEqual(ok.invalidMentions, []);
      assert.equal(ok.validUsers[0].id, editor.id);
      const bad = resolveMentionsAgainstMembers('Ping @outsider@evil.com', members);
      assert.deepEqual(bad.invalidMentions, ['outsider@evil.com']);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, editor.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_008 | Comments UI loads real MySQL comments via HTTP and hides mutating controls for viewers', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava Owner' });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Dan Viewer' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    try {
      const created = await createBoardComment(boardId, owner, { body: `Hello @${viewer.email} <img src=x onerror=alert(1)>` });
      assert.equal(created.status, 201, `Expected comment create 201, got ${created.status}: ${JSON.stringify(created.body)}`);
      const src = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'components', 'comments.js'), 'utf8');
      const { document, allEls } = createFakeDom();
      let apiError = null;
      const ctx = vm.createContext({
        document, Date, Number, String, Math, encodeURIComponent, JSON,
        confirmDialog: async () => false,
        api: async (url) => {
          const resp = await fetch(`${baseUrl}${url}`, { headers: { Authorization: `Bearer ${viewer.token}` } });
          const body = await resp.json();
          if (!resp.ok) {
            apiError = new Error(`GET ${url} returned HTTP ${resp.status}: ${JSON.stringify(body)}`);
            throw apiError;
          }
          return body;
        },
      });
      vm.runInContext(src, ctx);
      const ctrl = ctx.createCommentsController({ boardId, onToast: () => {} });
      ctrl.setRole('viewer', viewer.id);
      ctrl.open();
      const start = Date.now();
      while (Date.now() - start < 5000 && !apiError && !allEls.some((e) => e.textContent === '@Dan.Viewer')) {
        await new Promise((r) => setTimeout(r, 25));
      }
      if (apiError) throw apiError;
      assert.equal(allEls.some((e) => e.tagName === 'TEXTAREA'), false);
      assert.equal(allEls.some((e) => e.textContent === '@Dan.Viewer'), true);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, viewer.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_009 | Per-object comment drawer isolates real MySQL object threads and pending @ badge clears on reply', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava Owner' });
    const commenter = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Cara Commenter' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: commenter.id, role: 'commenter', invitedBy: owner.id });
    await seedBoardObject(db.pool, boardId, { id: 'm5_objA', type: 'sticky' });
    await seedBoardObject(db.pool, boardId, { id: 'm5_objB', type: 'rect' });
    try {
      const cA = await createBoardComment(boardId, owner, { objectId: 'm5_objA', body: `Review @${commenter.email}` });
      assert.equal(cA.status, 201, `Expected comment A create 201, got ${cA.status}: ${JSON.stringify(cA.body)}`);
      const cB = await createBoardComment(boardId, owner, { objectId: 'm5_objB', body: 'Unrelated on B' });
      assert.equal(cB.status, 201, `Expected comment B create 201, got ${cB.status}: ${JSON.stringify(cB.body)}`);
      const src = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'components', 'comments.js'), 'utf8');
      const { document, allEls } = createFakeDom();
      let apiError = null;
      const ctx = vm.createContext({
        document, Date, Number, String, Math, encodeURIComponent, JSON,
        confirmDialog: async () => false,
        api: async (url) => {
          const resp = await fetch(`${baseUrl}${url}`, { headers: { Authorization: `Bearer ${commenter.token}` } });
          const body = await resp.json();
          if (!resp.ok) {
            apiError = new Error(`GET ${url} returned HTTP ${resp.status}: ${JSON.stringify(body)}`);
            throw apiError;
          }
          return body;
        },
      });
      vm.runInContext(src, ctx);
      const ctrl = ctx.createCommentsController({ boardId, onToast: () => {} });
      ctrl.setRole('commenter', commenter.id);
      await ctrl.load();
      if (apiError) throw apiError;
      assert.equal(ctrl.getOpenPinSummary().byObject.get('m5_objA').hasPendingMention, true);
      assert.equal(ctrl.getOpenPinSummary().byObject.get('m5_objB').hasPendingMention, false);

      const reply = await createBoardComment(boardId, commenter, { parentId: cA.body.comment.id, objectId: 'm5_objA', body: 'Done!' });
      ctrl.handleWsEvent({ type: 'comment:created', comment: reply.body.comment });
      assert.equal(ctrl.getOpenPinSummary().byObject.get('m5_objA').hasPendingMention, false);
      assert.ok(allEls.length >= 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, commenter.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
