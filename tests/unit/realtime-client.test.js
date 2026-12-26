// Unit tests for browser CRDT client (public/js/vendor/yjs.min.js + public/js/board/realtime-sync.js) in node:vm.
// Run via: npm test  or  npm run test:qa
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import * as Y from 'yjs';
import { ROOT_DIR, reportCase } from '../setup/test-setup.js';

function createRealtimeVmContext({ localStorageMock = null } = {}) {
  const listeners = new Map();
  const mockNavigator = { onLine: true };
  const mockWindow = {
    location: { protocol: 'http:', host: 'localhost:3000' },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent: (type) => {
      for (const fn of [...(listeners.get(type) || [])]) {
        fn({ type });
      }
    },
  };
  const ctx = vm.createContext({
    console,
    TextEncoder,
    TextDecoder,
    crypto: globalThis.crypto,
    btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
    atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    navigator: mockNavigator,
    DEFAULT_STYLE: {
      sticky: { w: 220, h: 180, color: '#FEF08A', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
      rect: { w: 220, h: 140, color: '#BFDBFE', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
      connector: { w: 180, h: 0, color: '#334155', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
    },
    normalizeHex: (val, fallback) => {
      const s = String(val || '').trim();
      return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toUpperCase() : fallback;
    },
    normalizeRotation: (deg) => {
      const n = Math.round(Number(deg) || 0);
      return ((n % 360) + 360) % 360;
    },
    window: mockWindow,
    ...(localStorageMock ? { localStorage: localStorageMock } : {}),
  });

  const yjsCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'vendor', 'yjs.min.js'), 'utf8');
  const syncCode = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'board', 'realtime-sync.js'), 'utf8');
  vm.runInContext(yjsCode, ctx, { filename: 'yjs.min.js' });
  vm.runInContext(syncCode, ctx, { filename: 'realtime-sync.js' });
  return ctx;
}

function createFakeWebSocketClass(sentMessages, socketInstances) {
  return class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0; // CONNECTING
      socketInstances.push(this);
    }
    send(raw) {
      sentMessages.push(JSON.parse(String(raw)));
    }
    close() {
      this.readyState = 3;
      if (typeof this.onclose === 'function') this.onclose();
    }
    triggerOpen() {
      this.readyState = 1;
      if (typeof this.onopen === 'function') this.onopen();
    }
    triggerMessage(obj) {
      if (typeof this.onmessage === 'function') {
        this.onmessage({ data: JSON.stringify(obj) });
      }
    }
    triggerDrop() {
      this.readyState = 3;
      if (typeof this.onclose === 'function') this.onclose();
    }
  };
}

describe('Browser Yjs CRDT Client & Per-User Undo Isolation Checks', () => {
  test('TC_CLIENT_RT_001 | Browser Yjs bundle loads cleanly and applies server sync and remote deltas', () => {
    const ctx = createRealtimeVmContext();
    const sent = [];
    const sockets = [];
    const FakeWS = createFakeWebSocketClass(sent, sockets);

    const client = ctx.createRealtimeSyncClient();
    const snapshots = [];
    const statuses = [];
    client.init({
      boardId: 'b_vm_1',
      token: 'tok_vm_1',
      boardName: 'VM Board',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: FakeWS,
      onStatusChange: (s, lbl) => statuses.push(`${s}:${lbl}`),
      onStateApplied: (snap) => snapshots.push(snap),
    });

    const sock = sockets[0];
    sock.triggerOpen();

    // Server sends seeded state
    const serverDoc = new Y.Doc();
    serverDoc.transact(() => {
      serverDoc.getMap('meta').set('name', 'VM Synced Title');
      serverDoc.getMap('meta').set('bgColor', '#EFF6FF');
      const m = new Y.Map();
      m.set('id', 'obj_srv_1');
      m.set('type', 'sticky');
      m.set('x', 120);
      m.set('y', 90);
      m.set('w', 220);
      m.set('h', 180);
      m.set('text', 'From Server');
      m.set('color', '#FEF08A');
      serverDoc.getMap('objects').set('obj_srv_1', m);
    });
    sock.triggerMessage({
      type: 'yjs:sync',
      state: Buffer.from(Y.encodeStateAsUpdate(serverDoc)).toString('base64'),
    });

    const snap = client.getSnapshot();
    assert.equal(snap.boardName, 'VM Synced Title');
    assert.equal(snap.bgColor, '#EFF6FF');
    assert.equal(snap.objects.length, 1);
    assert.equal(snap.objects[0].text, 'From Server');
    assert.ok(statuses.includes('live:Live'));

    client.destroy();
    serverDoc.destroy();
    reportCase('TC_CLIENT_RT_001', 'realtime-sync.js', 'Load yjs.min.js in VM & apply yjs:sync state', `objects=${snap.objects.length}, title=${snap.boardName}`);
  });

  test('TC_CLIENT_RT_002 | Ctrl+Z / Undo only reverts local user edits and leaves remote collaborator objects untouched', () => {
    const ctx = createRealtimeVmContext();
    const sent = [];
    const sockets = [];
    const FakeWS = createFakeWebSocketClass(sent, sockets);

    const client = ctx.createRealtimeSyncClient();
    let undoState = { canUndo: false, canRedo: false };
    client.init({
      boardId: 'b_vm_undo',
      token: 'tok_a',
      boardName: 'Undo Isolation',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: FakeWS,
      onUndoStateChange: (st) => { undoState = st; },
    });
    sockets[0].triggerOpen();

    // User A (local) creates objA
    const objA = client.createObject({ type: 'sticky', x: 40, y: 40, text: 'User A Note' });
    assert.equal(undoState.canUndo, true);
    assert.equal(sent.some((m) => m.type === 'yjs:update'), true);

    // User B (remote) creates objB
    const peerDoc = new Y.Doc();
    let remoteUpdate = null;
    peerDoc.once('update', (u) => { remoteUpdate = u; });
    peerDoc.transact(() => {
      const m = new Y.Map();
      m.set('id', 'obj_peer_B');
      m.set('type', 'rect');
      m.set('x', 300);
      m.set('y', 100);
      m.set('w', 200);
      m.set('h', 120);
      m.set('text', 'User B Box');
      m.set('color', '#BFDBFE');
      peerDoc.getMap('objects').set('obj_peer_B', m);
    });
    sockets[0].triggerMessage({
      type: 'yjs:update',
      update: Buffer.from(remoteUpdate).toString('base64'),
      originUserId: 'u_peer',
    });

    assert.equal(client.getSnapshot().objects.length, 2);

    // User A presses Undo -> ONLY objA is removed; User B's box stays intact
    const didUndo = client.undo();
    assert.equal(didUndo, true);
    const afterUndo = client.getSnapshot().objects;
    assert.equal(afterUndo.length, 1);
    assert.equal(afterUndo[0].id, 'obj_peer_B');
    assert.equal(undoState.canRedo, true);

    // User A presses Redo -> objA returns cleanly
    const didRedo = client.redo();
    assert.equal(didRedo, true);
    const afterRedo = client.getSnapshot().objects;
    assert.equal(afterRedo.length, 2);
    assert.ok(afterRedo.some((o) => o.id === objA.id));

    client.destroy();
    peerDoc.destroy();
    reportCase('TC_CLIENT_RT_002', 'realtime-sync.js', 'Local Undo/Redo isolates teammate strokes', `afterUndoIds=${afterUndo.map((o) => o.id).join(',')}`);
  });

  test('TC_CLIENT_RT_003 | Local edits made offline queue cleanly and flush automatically on WebSocket reconnect', () => {
    const ctx = createRealtimeVmContext();
    const sent = [];
    const sockets = [];
    const FakeWS = createFakeWebSocketClass(sent, sockets);

    const client = ctx.createRealtimeSyncClient();
    client.init({
      boardId: 'b_vm_offline',
      token: 'tok_off',
      boardName: 'Offline Queue',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: FakeWS,
    });

    // Socket is still CONNECTING (not open) -> local edits queue in pendingUpdates
    client.createObject({ type: 'sticky', x: 50, y: 50, text: 'Offline Edit 1' });
    client.setBoardBackground('#ECFDF5');
    assert.equal(client.getPendingCount(), 2);
    assert.equal(sent.length, 0);

    // Now WS connects -> merged pending delta flushes automatically
    sockets[0].triggerOpen();
    assert.equal(client.getPendingCount(), 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'yjs:update');
    assert.equal(client.getSnapshot().objects.length, 1);
    assert.equal(client.getSnapshot().bgColor, '#ECFDF5');

    client.destroy();
    reportCase('TC_CLIENT_RT_003', 'realtime-sync.js', 'Offline queue buffers & merges deltas on reconnect', `flushedFrames=${sent.length}, pendingAfter=${client.getPendingCount()}`);
  });

  test('TC_CLIENT_RT_004 | Batch mutations and style patches apply atomically and revert in one undo step', () => {
    const ctx = createRealtimeVmContext();
    const sent = [];
    const sockets = [];
    const FakeWS = createFakeWebSocketClass(sent, sockets);

    const client = ctx.createRealtimeSyncClient();
    client.init({
      boardId: 'b_vm_batch',
      token: 'tok_batch',
      boardName: 'Batch Test',
      boardBgColor: '#F8FAFC',
      initialObjects: [
        { id: 'obj_1', type: 'rect', x: 10, y: 20, w: 120, h: 80, color: '#BFDBFE' },
        { id: 'obj_2', type: 'sticky', x: 200, y: 20, w: 220, h: 180, color: '#FEF08A' },
      ],
      WebSocketCtor: FakeWS,
    });
    sockets[0].triggerOpen();

    // Atomic move + color batch
    client.batchMutate({
      updates: [
        { id: 'obj_1', x: 110, color: '#FECACA' },
        { id: 'obj_2', y: 150 },
      ],
    });
    let objs = client.getSnapshot().objects;
    assert.equal(objs.find((o) => o.id === 'obj_1').x, 110);
    assert.equal(objs.find((o) => o.id === 'obj_1').color, '#FECACA');
    assert.equal(objs.find((o) => o.id === 'obj_2').y, 150);

    // One undo reverts both objects atomically
    client.undo();
    objs = client.getSnapshot().objects;
    assert.equal(objs.find((o) => o.id === 'obj_1').x, 10);
    assert.equal(objs.find((o) => o.id === 'obj_1').color, '#BFDBFE');
    assert.equal(objs.find((o) => o.id === 'obj_2').y, 20);

    client.destroy();
    reportCase('TC_CLIENT_RT_004', 'realtime-sync.js', 'Atomic batchMutate & single-step undo', 'batchRevertedAtomically=true');
  });

  test('TC_CLIENT_RT_005 | Pre-sync seed does not drop edits on server and Undo/Redo deltas sync cleanly', () => {
    const ctx = createRealtimeVmContext();
    const sent = [];
    const sockets = [];
    const FakeWS = createFakeWebSocketClass(sent, sockets);

    const serverDoc = new Y.Doc();
    serverDoc.transact(() => {
      serverDoc.getMap('meta').set('name', 'Shared Board');
      serverDoc.getMap('meta').set('bgColor', '#F8FAFC');
      const m = new Y.Map();
      serverDoc.getMap('objects').set('obj_seed', m);
      m.set('id', 'obj_seed');
      m.set('boardId', 'b_sync_ok');
      m.set('type', 'sticky');
      m.set('x', 100);
      m.set('y', 100);
      m.set('w', 220);
      m.set('h', 180);
      m.set('text', 'Original');
      m.set('color', '#FEF08A');
    });

    const client = ctx.createRealtimeSyncClient();
    client.init({
      boardId: 'b_sync_ok',
      token: 'tok_owner',
      boardName: 'Shared Board',
      boardBgColor: '#F8FAFC',
      initialObjects: [{ id: 'obj_seed', type: 'sticky', x: 100, y: 100, w: 220, h: 180, text: 'Original', color: '#FEF08A' }],
      WebSocketCtor: FakeWS,
    });
    sockets[0].triggerOpen();
    sockets[0].triggerMessage({
      type: 'yjs:sync',
      state: Buffer.from(Y.encodeStateAsUpdate(serverDoc)).toString('base64'),
    });

    // Apply every outgoing client frame onto serverDoc (simulating real server + viewer convergence)
    function drainToServer() {
      while (sent.length > 0) {
        const msg = sent.shift();
        if (msg.type === 'yjs:update') {
          Y.applyUpdate(serverDoc, new Uint8Array(Buffer.from(msg.update, 'base64')), 'ws');
        }
      }
    }

    client.patchObject('obj_seed', { x: 450, text: 'Moved' });
    client.createObject({ id: 'obj_new', type: 'sticky', x: 260, y: 140, text: 'New Note' });
    drainToServer();

    assert.equal(serverDoc.getMap('objects').get('obj_seed').get('x'), 450);
    assert.equal(serverDoc.getMap('objects').get('obj_seed').get('text'), 'Moved');
    assert.equal(serverDoc.getMap('objects').get('obj_new').get('text'), 'New Note');

    // Undo and Redo must transmit deltas so server and viewers stay identical with no clock gap
    client.undo();
    drainToServer();
    assert.equal(serverDoc.getMap('objects').has('obj_new'), false);

    client.redo();
    drainToServer();
    assert.equal(serverDoc.getMap('objects').get('obj_new').get('text'), 'New Note');

    client.patchObject('obj_new', { color: '#BBF7D0' });
    drainToServer();
    assert.equal(serverDoc.getMap('objects').get('obj_new').get('color'), '#BBF7D0');

    client.destroy();
    serverDoc.destroy();
    reportCase('TC_CLIENT_RT_005', 'realtime-sync.js', 'No clock gap after pre-sync seed & Undo/Redo syncs to server', 'existingEdit=true, create=true, undoRedoSynced=true');
  });

  test('TC_CLIENT_RT_006 | Client forwards live access updates/revocations and stops reconnecting after close code 4003', () => {
    const ctx = createRealtimeVmContext();
    const sent = [];
    const sockets = [];
    const FakeWS = createFakeWebSocketClass(sent, sockets);

    const accessEvents = [];
    const statuses = [];
    const client = ctx.createRealtimeSyncClient();
    client.init({
      boardId: 'b_acl_client',
      token: 'tok_acl',
      boardName: 'ACL Client',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: FakeWS,
      onAccessChange: (msg) => accessEvents.push(msg),
      onStatusChange: (s, lbl) => statuses.push(`${s}:${lbl}`),
    });

    try {
      const sock = sockets[0];
      sock.triggerOpen();
      sock.triggerMessage({ type: 'access:updated', boardId: 'b_acl_client', role: 'editor', canEdit: true });
      assert.equal(accessEvents[0]?.type, 'access:updated');
      assert.equal(accessEvents[0]?.role, 'editor');
      const undoState = client.getUndoState();
      assert.equal(undoState.canUndo, false);
      assert.equal(undoState.canRedo, false);

      assert.equal(client.sendSelection(['obj_1', ' obj_2 '], 'obj_2'), true);
      const selFrame = sent.find((m) => m.type === 'presence:selection');
      assert.ok(selFrame);
      assert.equal(selFrame.editingId, 'obj_2');
      assert.equal(selFrame.selectedIds.length, 2);

      assert.equal(client.sendTransform([{ id: ' obj_1 ', x: 12.6, y: -50, w: 200, h: 140, rotation: 405 }]), true);
      const txFrame = sent.find((m) => m.type === 'presence:transform');
      assert.ok(txFrame);
      assert.equal(txFrame.patches.length, 1);
      assert.equal(txFrame.patches[0].id, 'obj_1');
      assert.equal(txFrame.patches[0].x, 13);
      assert.equal(txFrame.patches[0].rotation, 45);

      sock.triggerMessage({ type: 'access:revoked', boardId: 'b_acl_client', reason: 'Removed' });
      assert.equal(accessEvents[1]?.type, 'access:revoked');

      sock.readyState = 3;
      sock.onclose({ code: 4003 });
      assert.equal(client.isActive(), false);
      assert.equal(client.isConnected(), false);
      assert.ok(statuses.includes('offline:Access removed'));
      reportCase('TC_CLIENT_RT_006', 'realtime-sync.js', 'Forward access:updated/revoked & halt reconnect on 4003', `events=${accessEvents.length}, activeAfter4003=false`);
    } finally {
      client.destroy();
    }
  });

  test('TC_CLIENT_RT_007 | Browser offline event, pong watchdog timeout, and unacked requeue preserve edits across reconnect', async () => {
    const ctx = createRealtimeVmContext();
    const sent = [];
    const sockets = [];
    const FakeWS = createFakeWebSocketClass(sent, sockets);

    const statuses = [];
    const client = ctx.createRealtimeSyncClient();
    client.init({
      boardId: 'b_offline_devtools',
      token: 'tok_dt',
      boardName: 'Offline Recovery',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      pingIntervalMs: 25,
      pongTimeoutMs: 30,
      WebSocketCtor: FakeWS,
      onStatusChange: (s, lbl) => statuses.push(`${s}:${lbl}`),
    });

    try {
      // 1) Initial live connection + server sync
      sockets[0].triggerOpen();
      assert.ok(statuses.includes('live:Live'));

      // 2) Simulate DevTools Offline (ws.readyState may still be 1 until closed by offline listener)
      ctx.navigator.onLine = false;
      ctx.window.dispatchEvent('offline');
      assert.equal(client.isConnected(), false);
      assert.ok(statuses.includes('offline:Offline'));

      // Create object while browser is offline -> must queue locally instead of dropping
      const offObj = client.createObject({ type: 'sticky', x: 140, y: 180, text: 'Created While Offline' });
      assert.equal(client.getPendingCount(), 1);
      const sentBeforeOnline = sent.length;

      // 3) Simulate DevTools back Online -> reconnects immediately, flushes pending update, clears on yjs:ack
      ctx.navigator.onLine = true;
      ctx.window.dispatchEvent('online');
      assert.equal(sockets.length, 2);
      sockets[1].triggerOpen();
      assert.equal(client.getPendingCount(), 0);
      assert.equal(client.getInFlightCount(), 1);
      const flushMsg = sent.slice(sentBeforeOnline).find((m) => m.type === 'yjs:update');
      assert.ok(flushMsg && flushMsg.clientSeq !== undefined);
      sockets[1].triggerMessage({ type: 'yjs:ack', clientSeq: flushMsg.clientSeq });
      assert.equal(client.getInFlightCount(), 0);

      // 4) Simulate silent half-open TCP drop (navigator.onLine stays true, user edits before drop, pong never arrives)
      client.patchObject(offObj.id, { x: 420 });
      assert.equal(client.getInFlightCount(), 1);
      await new Promise((r) => setTimeout(r, 95));
      // Watchdog closed zombie socket, requeued unacked edit, and scheduled reconnect
      assert.ok(client.getPendingCount() >= 1);
      assert.ok(statuses.includes('reconnecting:Reconnecting...'));

      reportCase(
        'TC_CLIENT_RT_007',
        'realtime-sync.js',
        'DevTools offline/online & pong timeout preserve and flush edits',
        `offlineQueued=true, ackCleared=true, watchdogRequeued=true`,
      );
    } finally {
      client.destroy();
    }
  });

  test('TC_CLIENT_RT_008 | Offline queue persists across tab reload in localStorage and clears after yjs:ack or 4003', () => {
    const store = new Map();
    const localStorageMock = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };

    // Tab session 1: go offline, create sticky, simulate reload via destroy()
    const ctx1 = createRealtimeVmContext({ localStorageMock });
    ctx1.navigator.onLine = false;
    const sent1 = [];
    const sockets1 = [];
    const client1 = ctx1.createRealtimeSyncClient();
    client1.init({
      boardId: 'b_reload_1',
      token: 'tok_r1',
      boardName: 'Reload Board',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: createFakeWebSocketClass(sent1, sockets1),
    });
    const saved = client1.createObject({ type: 'sticky', x: 180, y: 120, text: 'Survives Reload' });
    assert.ok(store.has('mirro_offline_queue:b_reload_1'));
    client1.destroy();
    // Queue must remain in localStorage across reload/unload
    assert.ok(store.has('mirro_offline_queue:b_reload_1'));

    // Tab session 2: reopen online -> restores edit immediately, merges sync, flushes, clears on ack
    const ctx2 = createRealtimeVmContext({ localStorageMock });
    const sent2 = [];
    const sockets2 = [];
    const client2 = ctx2.createRealtimeSyncClient();
    client2.init({
      boardId: 'b_reload_1',
      token: 'tok_r1',
      boardName: 'Reload Board',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: createFakeWebSocketClass(sent2, sockets2),
    });
    assert.ok(client2.getSnapshot().objects.some((o) => o.id === saved.id && o.text === 'Survives Reload'));
    assert.equal(client2.getPendingCount(), 1);

    sockets2[0].triggerOpen();
    const flushed = sent2.find((m) => m.type === 'yjs:update');
    assert.ok(flushed && flushed.clientSeq !== undefined);
    sockets2[0].triggerMessage({ type: 'yjs:ack', clientSeq: flushed.clientSeq });
    assert.equal(store.has('mirro_offline_queue:b_reload_1'), false);

    // Queue also clears immediately if access is revoked (4003)
    client2.patchObject(saved.id, { text: 'Blocked after revoke' });
    sockets2[0].readyState = 3;
    sockets2[0].onclose({ code: 4003 });
    assert.equal(store.has('mirro_offline_queue:b_reload_1'), false);

    client2.destroy();
    reportCase('TC_CLIENT_RT_008', 'realtime-sync.js', 'Persist offline queue across reload & clear on ack/4003', 'restored=true, clearedOnAck=true, clearedOn4003=true');
  });

  test('TC_CLIENT_RT_009 | Offline queue tolerates corrupted storage/quota errors and isolates queues per board', () => {
    // 1) Corrupted base64 in localStorage must not crash init()
    const corruptStore = new Map([['mirro_offline_queue:b_corrupt', '%%%not-valid-base64%%%']]);
    const corruptLs = {
      getItem: (k) => (corruptStore.has(k) ? corruptStore.get(k) : null),
      setItem: (k, v) => corruptStore.set(k, String(v)),
      removeItem: (k) => corruptStore.delete(k),
    };
    const ctxCorrupt = createRealtimeVmContext({ localStorageMock: corruptLs });
    ctxCorrupt.navigator.onLine = false;
    const cCorrupt = ctxCorrupt.createRealtimeSyncClient();
    cCorrupt.init({
      boardId: 'b_corrupt',
      token: 'tok_c',
      boardName: 'Corrupt',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: createFakeWebSocketClass([], []),
    });
    assert.equal(cCorrupt.getSnapshot().objects.length, 0);
    assert.equal(cCorrupt.getPendingCount(), 0);
    cCorrupt.destroy();

    // 2) QuotaExceededError on setItem must not throw during local editing
    const quotaLs = {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => {},
    };
    const ctxQuota = createRealtimeVmContext({ localStorageMock: quotaLs });
    ctxQuota.navigator.onLine = false;
    const cQuota = ctxQuota.createRealtimeSyncClient();
    cQuota.init({
      boardId: 'b_quota',
      token: 'tok_q',
      boardName: 'Quota',
      boardBgColor: '#F8FAFC',
      initialObjects: [],
      WebSocketCtor: createFakeWebSocketClass([], []),
    });
    const objQuota = cQuota.createObject({ type: 'sticky', x: 50, y: 60, text: 'Still works in RAM' });
    assert.ok(cQuota.getSnapshot().objects.some((o) => o.id === objQuota.id));
    assert.equal(cQuota.getPendingCount(), 1);
    cQuota.destroy();

    // 3) Separate boards keep independent localStorage queues
    const multiStore = new Map();
    const multiLs = {
      getItem: (k) => (multiStore.has(k) ? multiStore.get(k) : null),
      setItem: (k, v) => multiStore.set(k, String(v)),
      removeItem: (k) => multiStore.delete(k),
    };
    const ctxA = createRealtimeVmContext({ localStorageMock: multiLs });
    const ctxB = createRealtimeVmContext({ localStorageMock: multiLs });
    ctxA.navigator.onLine = false;
    ctxB.navigator.onLine = false;
    const clientA = ctxA.createRealtimeSyncClient();
    const clientB = ctxB.createRealtimeSyncClient();
    clientA.init({ boardId: 'b_one', token: 't1', boardName: 'One', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: createFakeWebSocketClass([], []) });
    clientB.init({ boardId: 'b_two', token: 't2', boardName: 'Two', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: createFakeWebSocketClass([], []) });

    const objA = clientA.createObject({ type: 'sticky', x: 10, y: 10, text: 'Board One Note' });
    const objB = clientB.createObject({ type: 'sticky', x: 20, y: 20, text: 'Board Two Note' });
    assert.ok(multiStore.has('mirro_offline_queue:b_one'));
    assert.ok(multiStore.has('mirro_offline_queue:b_two'));
    assert.notEqual(multiStore.get('mirro_offline_queue:b_one'), multiStore.get('mirro_offline_queue:b_two'));
    clientA.destroy();
    clientB.destroy();

    const ctxVerifyA = createRealtimeVmContext({ localStorageMock: multiLs });
    const cVA = ctxVerifyA.createRealtimeSyncClient();
    cVA.init({ boardId: 'b_one', token: 't1', boardName: 'One', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: createFakeWebSocketClass([], []) });
    assert.ok(cVA.getSnapshot().objects.some((o) => o.id === objA.id));
    assert.ok(!cVA.getSnapshot().objects.some((o) => o.id === objB.id));
    cVA.destroy();

    reportCase('TC_CLIENT_RT_009', 'realtime-sync.js', 'Handle corrupt base64, quota error & isolate multi-board queues', 'corruptSafe=true, quotaSafe=true, isolated=true');
  });

  test('TC_CLIENT_RT_010 | Concurrent offline vs online edits to the same text key converge to one identical value', () => {
    // Seed a shared server state with one sticky note
    const serverDoc = new Y.Doc();
    const sObjects = serverDoc.getMap('objects');
    const sMeta = serverDoc.getMap('meta');
    sMeta.set('name', 'Shared');
    sMeta.set('bgColor', '#F8FAFC');
    const sObj = new Y.Map();
    sObj.set('id', 'obj_conflict');
    sObj.set('type', 'sticky');
    sObj.set('x', 100);
    sObj.set('y', 100);
    sObj.set('w', 220);
    sObj.set('h', 180);
    sObj.set('text', 'Start');
    sObjects.set('obj_conflict', sObj);
    const seedB64 = Buffer.from(Y.encodeStateAsUpdate(serverDoc)).toString('base64');

    const ctxA = createRealtimeVmContext();
    const ctxB = createRealtimeVmContext();
    const sentA = [];
    const sentB = [];
    const socketsA = [];
    const socketsB = [];
    const clientA = ctxA.createRealtimeSyncClient();
    const clientB = ctxB.createRealtimeSyncClient();

    clientA.init({ boardId: 'b_conf', token: 'tA', boardName: 'Shared', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: createFakeWebSocketClass(sentA, socketsA) });
    clientB.init({ boardId: 'b_conf', token: 'tB', boardName: 'Shared', boardBgColor: '#F8FAFC', initialObjects: [], WebSocketCtor: createFakeWebSocketClass(sentB, socketsB) });

    socketsA[0].triggerOpen();
    socketsB[0].triggerOpen();
    socketsA[0].triggerMessage({ type: 'yjs:sync', state: seedB64 });
    socketsB[0].triggerMessage({ type: 'yjs:sync', state: seedB64 });

    // A goes offline and edits text to "hello"
    ctxA.navigator.onLine = false;
    ctxA.window.dispatchEvent('offline');
    clientA.patchObject('obj_conflict', { text: 'hello' });

    // B stays online and edits text to "hello world"
    clientB.patchObject('obj_conflict', { text: 'hello world' });
    const bDeltaMsg = sentB.find((m) => m.type === 'yjs:update');
    Y.applyUpdate(serverDoc, Buffer.from(bDeltaMsg.update, 'base64'));

    // A reconnects, receives server state containing B's edit, then flushes A's offline edit
    ctxA.navigator.onLine = true;
    ctxA.window.dispatchEvent('online');
    const latestSeed = Buffer.from(Y.encodeStateAsUpdate(serverDoc)).toString('base64');
    socketsA[1].triggerOpen();
    socketsA[1].triggerMessage({ type: 'yjs:sync', state: latestSeed });
    const aDeltaMsg = sentA.filter((m) => m.type === 'yjs:update').pop();
    Y.applyUpdate(serverDoc, Buffer.from(aDeltaMsg.update, 'base64'));

    // Server broadcasts A's delta to B so all three replicas hold the exact same converged text
    socketsB[0].triggerMessage({ type: 'yjs:update', update: aDeltaMsg.update });

    const serverText = serverDoc.getMap('objects').get('obj_conflict').get('text');
    const textA = clientA.getSnapshot().objects.find((o) => o.id === 'obj_conflict').text;
    const textB = clientB.getSnapshot().objects.find((o) => o.id === 'obj_conflict').text;
    assert.ok(serverText === 'hello' || serverText === 'hello world');
    assert.equal(textA, serverText);
    assert.equal(textB, serverText);

    clientA.destroy();
    clientB.destroy();
    reportCase('TC_CLIENT_RT_010', 'realtime-sync.js', 'Offline vs online same-key text edit converges identically across A, B & server', `winner="${serverText}"`);
  });
});

