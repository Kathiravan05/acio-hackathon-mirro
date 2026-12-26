// Unit & live WebSocket tests for src/modules/realtime/realtime.presence.js and public/js/board/presence.js.
// Run via: npm test  or  npm run test:qa
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'http';
import path from 'node:path';
import vm from 'node:vm';
import { WebSocket } from 'ws';
import { hashToken } from '../../src/utils/crypto.js';
import { ROOT_DIR, mockPoolController, registerMockDbHook, reportCase } from '../setup/test-setup.js';

registerMockDbHook();
const {
  sanitizeCursor,
  sanitizeTool,
  sanitizeObjectId,
  sanitizeSelectedIds,
  sanitizeTransformPatches,
  createPresenceTracker,
} = await import('../../src/modules/realtime/realtime.presence.js');
const { createRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js');
const { attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js');

beforeEach(() => {
  mockPoolController.reset();
});

async function startPresenceServer() {
  const roomManager = createRoomManager({ flushDebounceMs: 40, idleEvictMs: 80 });
  const server = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  const gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, roomManager });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseWsUrl: `ws://127.0.0.1:${port}`,
    gateway,
    async stop() {
      await gateway.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function connectAndCollect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    let presenceState = null;
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for presence:state'));
    }, 3000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      messages.push(msg);
      if (msg.type === 'presence:state') {
        presenceState = msg;
        clearTimeout(timer);
        resolve({ ws, presenceState, messages });
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function createPresenceVmContext() {
  const ctx = vm.createContext({
    console,
    normalizeHex: (val, fallback) => {
      const s = String(val || '').trim();
      return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toUpperCase() : fallback;
    },
    zoom: 1,
    activeTool: 'select',
    drawRoundedRect: () => {},
  });
  const code = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'board', 'presence.js'), 'utf8');
  vm.runInContext(code, ctx, { filename: 'presence.js' });
  return ctx;
}

describe('Real-Time Presence Avatars & Live Cursors', () => {
  test('TC_PRES_001 | Presence sanitizer clamps cursor coordinates, rejects invalid values, and allowlists tools', () => {
    assert.deepEqual(sanitizeCursor({ x: 120.4, y: -99.8 }), { x: 120, y: -100 });
    assert.deepEqual(sanitizeCursor({ x: 999999, y: -999999 }), { x: 100000, y: -100000 });
    assert.equal(sanitizeCursor({ x: Number.NaN, y: 10 }), null);
    assert.equal(sanitizeCursor(null), null);
    assert.equal(sanitizeTool('STICKY'), 'sticky');
    assert.equal(sanitizeTool('rm -rf /'), 'select');

    const tracker = createPresenceTracker();
    tracker.join('b_1', { connectionId: 'c1', userId: 'u1', userName: 'Ada', userColor: '#2563EB', role: 'editor' });
    tracker.updateCursor('b_1', 'c1', { x: 250, y: 310 }, 'rect');
    const list = tracker.listBoardPresence('b_1');
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].cursor, { x: 250, y: 310 });
    assert.equal(list[0].tool, 'rect');
    assert.equal('email' in list[0], false);
    tracker.leave('b_1', 'c1');
    assert.equal(tracker.listBoardPresence('b_1').length, 0);
    reportCase('TC_PRES_001', 'realtime.presence', 'Sanitize cursor coords, allowlist tools & omit emails', 'clamped=[-100000..100000], emptyAfterLeave=true');
  });

  test('TC_PRES_002 | WebSocket gateway relays presence:state, presence:join, presence:cursor, and presence:leave across collaborators', async () => {
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Presence Board', bgColor: '#F8FAFC' }]];
      return [[]];
    });
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_p_a')) {
          return [[{ id: 'u_a', name: 'Ada Lovelace', email: 'ada@secret.local', color: '#2563EB', expires_at: Date.now() + 60000 }]];
        }
        return [[{ id: 'u_b', name: 'Grace Hopper', email: 'grace@secret.local', color: '#059669', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'editor' }]];
      return [[]];
    });

    const srv = await startPresenceServer();
    try {
      const cA = await connectAndCollect(`${srv.baseWsUrl}/ws/boards/b_pres_1?token=tok_p_a`);
      assert.equal(cA.presenceState.users.length, 1);
      assert.equal(cA.presenceState.users[0].name, 'Ada Lovelace');
      assert.equal('email' in cA.presenceState.users[0], false);

      const cB = await connectAndCollect(`${srv.baseWsUrl}/ws/boards/b_pres_1?token=tok_p_b`);
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(cB.presenceState.users.length, 2);
      const joinEvt = cA.messages.find((m) => m.type === 'presence:join');
      assert.ok(joinEvt);
      assert.equal(joinEvt.user.name, 'Grace Hopper');

      // B moves cursor and clears it
      cB.ws.send(JSON.stringify({ type: 'presence:cursor', cursor: { x: 420, y: 180 }, tool: 'sticky' }));
      await new Promise((r) => setTimeout(r, 40));
      const cursorEvt = cA.messages.find((m) => m.type === 'presence:cursor');
      assert.ok(cursorEvt);
      assert.deepEqual(cursorEvt.cursor, { x: 420, y: 180 });
      assert.equal(cursorEvt.tool, 'sticky');

      // B disconnects -> A receives presence:leave
      const closed = new Promise((r) => cB.ws.once('close', r));
      cB.ws.close();
      await closed;
      await new Promise((r) => setTimeout(r, 40));

      const leaveEvt = cA.messages.find((m) => m.type === 'presence:leave');
      assert.ok(leaveEvt);
      assert.equal(leaveEvt.userId, 'u_b');
      assert.equal(srv.gateway.getRoomStats().presence.boards.b_pres_1, 1);

      cA.ws.close();
      reportCase('TC_PRES_002', 'realtime.gateway', 'Broadcast presence state, join, cursor & leave events', 'join=true, cursor=(420,180), leave=true');
    } finally {
      await srv.stop();
    }
  });

  test('TC_PRES_003 | Browser presence client deduplicates multi-tab avatars and hides stale remote cursors', () => {
    const ctx = createPresenceVmContext();
    let clock = 10000;
    const client = ctx.createPresenceTrackerClient({ now: () => clock });

    assert.equal(ctx.getCollaboratorInitials('Ada Lovelace'), 'AL');
    assert.equal(ctx.getCollaboratorInitials('Sam'), 'SA');

    client.handleMessage({
      type: 'presence:state',
      selfConnectionId: 'ws_self',
      users: [
        { connectionId: 'ws_self', userId: 'u_self', name: 'Me', color: '#2563EB', role: 'owner', cursor: { x: 1, y: 1 }, lastActive: clock },
        { connectionId: 'ws_1', userId: 'u_ada', name: 'Ada Lovelace', color: '#059669', role: 'editor', cursor: { x: 100, y: 200 }, lastActive: clock },
        { connectionId: 'ws_2', userId: 'u_ada', name: 'Ada Lovelace', color: '#059669', role: 'editor', cursor: null, lastActive: clock + 50 },
      ],
    });

    // Self excluded; Ada's 2 tabs deduplicated to 1 avatar; active cursor still visible
    assert.equal(client.getPeerCount(), 2);
    assert.equal(client.getUniqueUsers().length, 1);
    assert.equal(client.getVisibleCursors().length, 1);

    // Advance clock past 15s stale threshold -> cursor fades out automatically
    clock += 20000;
    assert.equal(client.getVisibleCursors().length, 0);

    // Fresh cursor update brings it back
    client.handleMessage({
      type: 'presence:cursor',
      connectionId: 'ws_2',
      cursor: { x: 300, y: 400 },
      tool: 'rect',
      updatedAt: clock,
    });
    assert.equal(client.getVisibleCursors().length, 1);
    assert.equal(client.getVisibleCursors()[0].cursor.x, 300);
    assert.equal(client.getVisibleCursors()[0].cursor.y, 400);

    reportCase('TC_PRES_003', 'presence.js', 'Deduplicate multi-tab avatars & expire stale cursors', 'uniqueUsers=1, visibleAfterStale=0, restored=1');
  });

  test('TC_PRES_004 | Sanitizer and WS gateway relay presence:selection for editors and block selection spoofing from viewers', async () => {
    assert.equal(sanitizeObjectId(' obj_abc_1 '), 'obj_abc_1');
    assert.equal(sanitizeObjectId('bad id with spaces!'), null);
    assert.deepEqual(sanitizeSelectedIds(['obj_1', 'obj_1', 'bad id', 'obj_2']), ['obj_1', 'obj_2']);

    const tracker = createPresenceTracker();
    tracker.join('b_sel', { connectionId: 'c1', userId: 'u1', userName: 'Ada', userColor: '#2563EB', role: 'editor' });
    const updated = tracker.updateSelection('b_sel', 'c1', ['obj_1'], 'obj_2');
    assert.deepEqual(updated.selectedIds, ['obj_1', 'obj_2']);
    assert.equal(updated.editingId, 'obj_2');

    // Downgrading user to viewer clears active selection/editing immediately
    const downgraded = tracker.updateRole('b_sel', 'u1', 'viewer');
    assert.equal(downgraded.length, 1);
    assert.deepEqual(downgraded[0].selectedIds, []);
    assert.equal(downgraded[0].editingId, null);

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Selection Presence Board', bgColor: '#F8FAFC' }]];
      return [[]];
    });
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_sel_a')) {
          return [[{ id: 'u_a', name: 'Ada Lovelace', email: 'ada@secret.local', color: '#2563EB', expires_at: Date.now() + 60000 }]];
        }
        return [[{ id: 'u_b', name: 'Grace Hopper', email: 'grace@secret.local', color: '#059669', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) {
        if (params[1] === 'u_a') return [[{ role: 'viewer' }]];
        return [[{ role: 'editor' }]];
      }
      return [[]];
    });

    const srv = await startPresenceServer();
    try {
      const cA = await connectAndCollect(`${srv.baseWsUrl}/ws/boards/b_pres_sel?token=tok_sel_a`);
      const cB = await connectAndCollect(`${srv.baseWsUrl}/ws/boards/b_pres_sel?token=tok_sel_b`);
      await new Promise((r) => setTimeout(r, 40));

      // Editor B selects obj_1 and opens inline editor on obj_2 -> Viewer A receives presence:selection
      cB.ws.send(JSON.stringify({ type: 'presence:selection', selectedIds: ['obj_1'], editingId: 'obj_2' }));
      await new Promise((r) => setTimeout(r, 40));
      const selEvt = cA.messages.find((m) => m.type === 'presence:selection');
      assert.ok(selEvt);
      assert.equal(selEvt.userId, 'u_b');
      assert.deepEqual(selEvt.selectedIds, ['obj_1', 'obj_2']);
      assert.equal(selEvt.editingId, 'obj_2');

      // Viewer A tries to send a selection frame -> server forces empty arrays/null
      cA.ws.send(JSON.stringify({ type: 'presence:selection', selectedIds: ['obj_hack'], editingId: 'obj_hack' }));
      await new Promise((r) => setTimeout(r, 40));
      const spoofEvt = cB.messages.find((m) => m.type === 'presence:selection');
      assert.ok(spoofEvt);
      assert.deepEqual(spoofEvt.selectedIds, []);
      assert.equal(spoofEvt.editingId, null);

      cA.ws.close();
      cB.ws.close();
      reportCase('TC_PRES_004', 'realtime.presence + gateway', 'Relay editor object selection/editing & strip viewer spoof', 'editorRelayed=true, viewerBlocked=true');
    } finally {
      await srv.stop();
    }
  });

  test('TC_PRES_005 | Browser presence client aggregates remote editors per object, clears on role downgrade, and draws badges cleanly', () => {
    const ctx = createPresenceVmContext();
    let renderCount = 0;
    ctx.scheduleRender = () => { renderCount += 1; };
    ctx.getBounds = (o) => ({ minX: o.x, minY: o.y, maxX: o.x + o.w, maxY: o.y + o.h });
    ctx.normalizeRotation = (d) => Number(d || 0);

    const drawnTexts = [];
    const mockCtx = {
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      closePath() {},
      arc() {},
      ellipse() {},
      stroke() {},
      fill() {},
      setLineDash() {},
      measureText: (t) => ({ width: String(t).length * 7 }),
      fillText: (t) => drawnTexts.push(String(t)),
    };

    ctx.handleBoardPresenceMessage({
      type: 'presence:state',
      selfConnectionId: 'ws_self',
      users: [
        { connectionId: 'ws_ada_1', userId: 'u_ada', name: 'Ada Lovelace', color: '#059669', role: 'editor', selectedIds: ['obj_1'], editingId: null },
        { connectionId: 'ws_ada_2', userId: 'u_ada', name: 'Ada Lovelace', color: '#059669', role: 'editor', selectedIds: ['obj_1'], editingId: 'obj_1' },
        { connectionId: 'ws_grace', userId: 'u_grace', name: 'Grace Hopper', color: '#DC2626', role: 'editor', selectedIds: ['obj_1'], editingId: null },
      ],
    });

    const initialRender = renderCount;
    const actors = vm.runInContext("boardPresence.getRemoteSelections().get('obj_1')", ctx);
    assert.equal(actors.length, 2);
    assert.equal(actors[0].name, 'Ada Lovelace');
    assert.equal(actors[0].isEditing, true);
    assert.equal(actors[1].name, 'Grace Hopper');
    assert.equal(actors[1].isEditing, false);

    ctx.drawRemoteSelections(mockCtx, [
      { id: 'obj_1', type: 'sticky', x: 50, y: 60, w: 200, h: 160, rotation: 0 },
    ]);
    assert.ok(drawnTexts.includes('Ada · editing'));
    assert.ok(drawnTexts.includes('Grace'));

    // Downgrading Ada to viewer clears her selection highlight immediately
    ctx.handleBoardPresenceMessage({ type: 'presence:role', userId: 'u_ada', role: 'viewer' });
    assert.ok(renderCount > initialRender);
    const afterDowngrade = vm.runInContext("boardPresence.getRemoteSelections().get('obj_1')", ctx);
    assert.equal(afterDowngrade.length, 1);
    assert.equal(afterDowngrade[0].name, 'Grace Hopper');

    reportCase('TC_PRES_005', 'presence.js', 'Aggregate remote editing badges, draw Canvas pills & clear on viewer downgrade', `labels=${drawnTexts.join('|')}`);
  });

  test('TC_PRES_006 | Presence sanitizer and tracker enforce null/missing-room guards, 50-item selection cap, and multi-connection leave', () => {
    assert.equal(sanitizeCursor('not-obj'), null);
    assert.equal(sanitizeCursor({ x: 10, y: Number.NaN }), null);
    assert.equal(sanitizeTool(null, 'hand'), 'hand');
    assert.equal(sanitizeObjectId(123), null);
    assert.deepEqual(sanitizeSelectedIds(null), []);

    const overCap = Array.from({ length: 55 }, (_, i) => `obj_${i}`);
    assert.equal(sanitizeSelectedIds(overCap).length, 50);

    const tracker = createPresenceTracker();
    assert.equal(tracker.join('', { connectionId: 'c1' }), null);
    assert.equal(tracker.join('b_1', {}), null);
    assert.equal(tracker.leave('b_missing', 'c1'), null);
    assert.equal(tracker.updateCursor('b_missing', 'c1', { x: 1, y: 2 }), null);
    assert.equal(tracker.updateSelection('b_missing', 'c1', ['obj_1'], null), null);
    assert.deepEqual(tracker.updateRole('b_missing', 'u1', 'editor'), []);
    assert.deepEqual(tracker.listBoardPresence('b_missing'), []);

    // Defaults applied when optional meta fields omitted
    const joinedDefault = tracker.join('b_edge', { connectionId: 'c_1' });
    assert.equal(joinedDefault.name, 'Collaborator');
    assert.equal(joinedDefault.role, 'viewer');
    tracker.join('b_edge', { connectionId: 'c_2', userId: 'u_2', name: 'Sam', color: '#059669', role: 'editor' });

    assert.equal(tracker.leave('b_edge', 'c_missing'), null);
    assert.equal(tracker.updateCursor('b_edge', 'c_missing', { x: 0, y: 0 }), null);
    assert.equal(tracker.updateSelection('b_edge', 'c_missing', ['obj_1'], null), null);

    // updateCursor without tool keeps current tool
    const c2Cursor = tracker.updateCursor('b_edge', 'c_2', { x: 15, y: 25 });
    assert.equal(c2Cursor.tool, 'select');

    // 50-item cap prevents adding extra editingId past 50; updateRole to editor preserves selection
    const cappedSel = tracker.updateSelection('b_edge', 'c_2', overCap, 'obj_extra_51');
    assert.equal(cappedSel.selectedIds.length, 50);
    assert.equal(cappedSel.selectedIds.includes('obj_extra_51'), false);
    const nonEditSel = tracker.updateSelection('b_edge', 'c_2', ['obj_keep'], null);
    assert.equal(nonEditSel.editingId, null);

    const roleUpdated = tracker.updateRole('b_edge', 'u_2', 'editor');
    assert.equal(roleUpdated.length, 1);
    assert.deepEqual(roleUpdated[0].selectedIds, ['obj_keep']);
    assert.equal(tracker.getStats().totalPresence, 2);

    // Leaving one connection keeps room map intact until last leaves
    tracker.leave('b_edge', 'c_1');
    assert.equal(tracker.getStats().boardCount, 1);
    tracker.clear();
    assert.equal(tracker.getStats().boardCount, 0);

    reportCase('TC_PRES_006', 'realtime.presence', 'Enforce null guards, 50-ID selection cap & multi-conn cleanup', 'cap=50, guards=true');
  });

  test('TC_PRES_007 | Sanitizer, WS gateway, and browser presence relay live object drag transforms and block viewer spoofing', async () => {
    assert.deepEqual(sanitizeTransformPatches(null), []);
    const overCap = Array.from({ length: 55 }, (_, i) => ({ id: `obj_${i}`, x: i, y: i, w: 100, h: 80, rotation: 0 }));
    assert.equal(sanitizeTransformPatches(overCap).length, 50);

    const sanitized = sanitizeTransformPatches([
      null,
      { id: 'bad id!', x: 10, y: 20, w: 100, h: 80 },
      { id: 'obj_1', x: 999999, y: -999999, w: 220.4, h: 180.6, rotation: -45 },
      { id: 'obj_1', x: 1, y: 1, w: 10, h: 10 },
      { id: 'obj_nan', x: Number.NaN, y: 0, w: 10, h: 10 },
      { id: 'obj_rot_bad', x: 5, y: 6, w: 70, h: 80, rotation: 'invalid' },
    ]);
    assert.equal(sanitized.length, 2);
    assert.equal(sanitized[0].id, 'obj_1');
    assert.equal(sanitized[0].x, 100000);
    assert.equal(sanitized[0].y, -100000);
    assert.equal(sanitized[0].w, 220);
    assert.equal(sanitized[0].h, 181);
    assert.equal(sanitized[0].rotation, 315);
    assert.equal(sanitized[1].id, 'obj_rot_bad');
    assert.equal(sanitized[1].rotation, 0);

    const tracker = createPresenceTracker();
    assert.equal(tracker.updateTransform('b_missing', 'c1', []), null);
    tracker.join('b_tx', { connectionId: 'c1', userId: 'u1', userName: 'Ada', userColor: '#2563EB', role: 'editor' });
    assert.equal(tracker.updateTransform('b_tx', 'c_missing', []), null);
    const txRes = tracker.updateTransform('b_tx', 'c1', [{ id: 'obj_1', x: 300, y: 220, w: 220, h: 180, rotation: 15 }]);
    assert.equal(txRes.transforms.length, 1);
    assert.equal(txRes.transforms[0].x, 300);

    // Downgrade clears active transforms immediately
    const downTx = tracker.updateRole('b_tx', 'u1', 'viewer');
    assert.deepEqual(downTx[0].transforms, []);

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Live Drag Board', bgColor: '#F8FAFC' }]];
      return [[]];
    });
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_tx_a')) {
          return [[{ id: 'u_a', name: 'Ada Lovelace', email: 'ada@secret.local', color: '#2563EB', expires_at: Date.now() + 60000 }]];
        }
        return [[{ id: 'u_b', name: 'Grace Hopper', email: 'grace@secret.local', color: '#059669', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) {
        if (params[1] === 'u_a') return [[{ role: 'viewer' }]];
        return [[{ role: 'editor' }]];
      }
      return [[]];
    });

    const srv = await startPresenceServer();
    try {
      const cA = await connectAndCollect(`${srv.baseWsUrl}/ws/boards/b_pres_tx?token=tok_tx_a`);
      const cB = await connectAndCollect(`${srv.baseWsUrl}/ws/boards/b_pres_tx?token=tok_tx_b`);
      await new Promise((r) => setTimeout(r, 40));

      // Editor B streams live drag transform -> Viewer A receives it
      cB.ws.send(JSON.stringify({
        type: 'presence:transform',
        patches: [{ id: 'obj_drag', x: 420, y: 260, w: 220, h: 180, rotation: 30 }],
      }));
      await new Promise((r) => setTimeout(r, 40));
      const txEvt = cA.messages.find((m) => m.type === 'presence:transform');
      assert.ok(txEvt);
      assert.equal(txEvt.patches.length, 1);
      assert.equal(txEvt.patches[0].x, 420);
      assert.equal(txEvt.patches[0].y, 260);
      assert.equal(txEvt.patches[0].rotation, 30);

      // Viewer A tries to spoof object movement -> server clears patches
      cA.ws.send(JSON.stringify({
        type: 'presence:transform',
        patches: [{ id: 'obj_hack', x: 999, y: 999, w: 100, h: 100, rotation: 0 }],
      }));
      await new Promise((r) => setTimeout(r, 40));
      const spoofEvt = cB.messages.find((m) => m.type === 'presence:transform');
      assert.ok(spoofEvt);
      assert.deepEqual(spoofEvt.patches, []);

      // Verify browser presence client applies & clears live transforms cleanly
      const ctx = createPresenceVmContext();
      let renderTicks = 0;
      const sentTransforms = [];
      ctx.scheduleRender = () => { renderTicks += 1; };
      ctx.canEdit = true;
      ctx.realtimeSync = {
        isConnected: () => true,
        sendSelection: () => true,
        sendTransform: (p) => { sentTransforms.push(p); return true; },
      };

      ctx.handleBoardPresenceMessage({
        type: 'presence:state',
        selfConnectionId: 'ws_self',
        users: [
          { connectionId: 'ws_grace', userId: 'u_grace', name: 'Grace', color: '#059669', role: 'editor', transforms: [] },
        ],
      });
      ctx.handleBoardPresenceMessage({
        type: 'presence:transform',
        connectionId: 'ws_grace',
        patches: [{ id: 'obj_drag', x: 510, y: 310, w: 220, h: 180, rotation: 0 }],
      });
      const livePatch = vm.runInContext("getRemoteTransformMap().get('obj_drag')", ctx);
      assert.equal(livePatch.x, 510);
      assert.equal(livePatch.y, 310);

      ctx.handleBoardPresenceMessage({ type: 'presence:role', userId: 'u_grace', role: 'viewer' });
      const afterRoleClear = vm.runInContext("getRemoteTransformMap().has('obj_drag')", ctx);
      assert.equal(afterRoleClear, false);
      assert.ok(renderTicks >= 2);

      ctx.emitPresenceTransform([{ id: 'obj_mine', x: 140, y: 180, w: 200, h: 120, rotation: 0 }]);
      ctx.clearPresenceTransform();
      assert.equal(sentTransforms.length, 2);
      assert.equal(sentTransforms[0][0].x, 140);
      assert.equal(sentTransforms[1].length, 0);

      cA.ws.close();
      cB.ws.close();
      reportCase('TC_PRES_007', 'realtime.presence + gateway + presence.js', 'Relay live object drag transforms, block viewer spoof & clear on release/downgrade', 'liveDragRelayed=true, viewerBlocked=true');
    } finally {
      await srv.stop();
    }
  });
});
