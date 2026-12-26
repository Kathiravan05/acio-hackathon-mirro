// Unit & room-lifecycle tests for src/modules/realtime/realtime.sync.js & realtime.rooms.js + WS CRDT relay.
// Run via: npm test  or  npm run test:qa
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import * as Y from 'yjs';
import { WebSocket } from 'ws';
import { hashToken } from '../../src/utils/crypto.js';
import { mockPoolController, registerMockDbHook, reportCase } from '../setup/test-setup.js';

registerMockDbHook();
const {
  sanitizeCrdtObject,
  writeObjectToYMap,
  yEntryToPlainObject,
  seedRoomDocFromDb,
  flushDirtyRoomToDb,
} = await import('../../src/modules/realtime/realtime.sync.js');
const { createRoomManager, defaultRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js');
const { attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js');
const {
  updateShareLink,
  inviteOrUpdateMember,
  removeBoardMember,
  joinBoardViaShareLink,
} = await import('../../src/modules/sharing/share.service.js');

beforeEach(() => {
  mockPoolController.reset();
});

async function startCrdtServer(roomOpts = {}) {
  const roomManager = createRoomManager({ flushDebounceMs: 40, idleEvictMs: 80, ...roomOpts });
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
    roomManager,
    async stop() {
      await gateway.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function connectClientAndSync(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    let welcome = null;
    let initialSync = null;
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for initial ws:connected + yjs:sync'));
    }, 3000);

    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      messages.push(msg);
      if (msg.type === 'ws:connected') welcome = msg;
      if (msg.type === 'yjs:sync') initialSync = msg;
      if (welcome && initialSync) {
        clearTimeout(timer);
        resolve({ ws, welcome, initialSync, messages });
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe('Yjs CRDT Board Rooms & MySQL Persistence Bridge', () => {
  test('TC_CRDT_001 | CRDT sanitizer enforces allowed shapes, clamps dimensions, and strips unsafe colors', () => {
    const badType = sanitizeCrdtObject('b_1', 'obj_bad', { type: 'script', x: 10, y: 10 });
    const clamped = sanitizeCrdtObject('b_1', 'obj_1', {
      type: 'connector',
      x: -500000,
      y: 250.7,
      w: -120,
      h: 45,
      rotation: 90,
      color: 'javascript:alert(1)',
      textColor: '#2563eb',
      fontSize: 999,
      fontFamily: 'MONOSPACE',
      zIndex: 7.8,
    });

    assert.equal(badType, null);
    assert.equal(clamped.x, -100000);
    assert.equal(clamped.y, 251);
    assert.equal(clamped.w, -120);
    assert.equal(clamped.rotation, 0);
    assert.equal(clamped.color, '#334155');
    assert.equal(clamped.textColor, '#2563EB');
    assert.equal(clamped.fontSize, 96);
    assert.equal(clamped.fontFamily, 'sans');
    assert.equal(clamped.zIndex, 8);
    reportCase('TC_CRDT_001', 'realtime.sync', 'Sanitize CRDT objects & block invalid types', `x=${clamped.x}, rot=${clamped.rotation}, color=${clamped.color}`);
  });

  test('TC_CRDT_002 | Lazy room seeds Y.Doc from DB rows and evicts idle rooms cleanly after last user disconnects', async () => {
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) {
        return [[{ name: 'Sprint Board', bgColor: '#EFF6FF' }]];
      }
      if (sql.includes('FROM board_objects')) {
        return [[{
          id: 'obj_seed_1',
          boardId: 'b_lazy_1',
          type: 'sticky',
          x: 100,
          y: 120,
          w: 220,
          h: 180,
          text: 'Seeded Note',
          color: '#FEF08A',
          rotation: 0,
          textColor: '#0F172A',
          fontFamily: 'sans',
          fontSize: 0,
          isBold: 0,
          isItalic: 0,
          bgColor: '',
          flipX: 0,
          flipY: 0,
          textAlign: '',
          textVAlign: '',
          zIndex: 0,
        }]];
      }
      return [[]];
    });
    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) {
        return [[{ id: 'u_1', name: 'Ava', email: 'ava@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'owner' }]];
      return [[]];
    });

    const srv = await startCrdtServer({ idleEvictMs: 60 });
    try {
      const client = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_lazy_1?token=tok_1`);
      const localDoc = new Y.Doc();
      Y.applyUpdate(localDoc, new Uint8Array(Buffer.from(client.initialSync.state, 'base64')));

      assert.equal(localDoc.getMap('meta').get('name'), 'Sprint Board');
      assert.equal(localDoc.getMap('meta').get('bgColor'), '#EFF6FF');
      assert.equal(localDoc.getMap('objects').get('obj_seed_1').get('text'), 'Seeded Note');
      assert.equal(srv.roomManager.getRoomStats().roomCount, 1);

      const closed = new Promise((r) => client.ws.once('close', r));
      client.ws.close();
      await closed;

      await new Promise((r) => setTimeout(r, 120));
      assert.equal(srv.roomManager.getRoomStats().roomCount, 0);
      localDoc.destroy();
      reportCase('TC_CRDT_002', 'realtime.rooms', 'Seed Y.Doc from DB & evict idle room after disconnect', 'seeded=1, roomCountAfterEvict=0');
    } finally {
      await srv.stop();
    }
  });

  test('TC_CRDT_003 | Concurrent field edits from two editors merge cleanly and converge to identical state', async () => {
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Collab', bgColor: '#F8FAFC' }]];
      return [[]];
    });
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_a')) {
          return [[{ id: 'u_a', name: 'Ava', email: 'a@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
        }
        return [[{ id: 'u_b', name: 'Ben', email: 'b@mirro.app', color: '#16A34A', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'editor' }]];
      return [[]];
    });

    const srv = await startCrdtServer();
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    try {
      const cA = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_merge_1?token=tok_a`);
      const cB = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_merge_1?token=tok_b`);
      Y.applyUpdate(docA, new Uint8Array(Buffer.from(cA.initialSync.state, 'base64')));
      Y.applyUpdate(docB, new Uint8Array(Buffer.from(cB.initialSync.state, 'base64')));

      cA.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'yjs:update') Y.applyUpdate(docA, new Uint8Array(Buffer.from(msg.update, 'base64')), 'remote');
      });
      cB.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'yjs:update') Y.applyUpdate(docB, new Uint8Array(Buffer.from(msg.update, 'base64')), 'remote');
      });

      // Editor A creates sticky note
      let deltaA = null;
      docA.once('update', (u) => { deltaA = u; });
      docA.transact(() => {
        const m = new Y.Map();
        docA.getMap('objects').set('obj_shared', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_merge_1', 'obj_shared', { type: 'sticky', x: 50, y: 60, text: 'Initial', color: '#FEF08A' }));
      });
      cA.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(deltaA).toString('base64') }));
      await new Promise((r) => setTimeout(r, 40));

      // Now concurrently: A moves (x, y) while B changes color
      let moveDeltaA = null;
      let colorDeltaB = null;
      docA.once('update', (u) => { moveDeltaA = u; });
      docB.once('update', (u) => { colorDeltaB = u; });
      docA.transact(() => {
        docA.getMap('objects').get('obj_shared').set('x', 320);
        docA.getMap('objects').get('obj_shared').set('y', 240);
      });
      docB.transact(() => {
        docB.getMap('objects').get('obj_shared').set('color', '#BBF7D0');
      });

      cA.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(moveDeltaA).toString('base64') }));
      cB.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(colorDeltaB).toString('base64') }));
      await new Promise((r) => setTimeout(r, 60));

      const snapA = docA.getMap('objects').get('obj_shared').toJSON();
      const snapB = docB.getMap('objects').get('obj_shared').toJSON();
      assert.deepEqual(snapA, snapB);
      assert.equal(snapA.x, 320);
      assert.equal(snapA.color, '#BBF7D0');

      cA.ws.close();
      cB.ws.close();
      reportCase('TC_CRDT_003', 'realtime.rooms', 'Concurrent CRDT edits merge cleanly across editors', `x=${snapA.x}, color=${snapA.color}`);
    } finally {
      docA.destroy();
      docB.destroy();
      await srv.stop();
    }
  });

  test('TC_CRDT_004 | Server blocks viewer/commenter writes and prevents non-owner editors from renaming the board', async () => {
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Protected Board', bgColor: '#F8FAFC' }]];
      return [[]];
    });
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_view')) {
          return [[{ id: 'u_v', name: 'Vic', email: 'v@mirro.app', color: '#64748B', expires_at: Date.now() + 60000 }]];
        }
        return [[{ id: 'u_e', name: 'Eli', email: 'e@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) {
        return [[{ role: params[1] === 'u_v' ? 'viewer' : 'editor' }]];
      }
      return [[]];
    });

    const srv = await startCrdtServer();
    const docView = new Y.Doc();
    const docEdit = new Y.Doc();
    try {
      const cView = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_rbac_1?token=tok_view`);
      const cEdit = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_rbac_1?token=tok_edit`);
      Y.applyUpdate(docView, new Uint8Array(Buffer.from(cView.initialSync.state, 'base64')));
      Y.applyUpdate(docEdit, new Uint8Array(Buffer.from(cEdit.initialSync.state, 'base64')));

      const viewErrors = [];
      cView.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ws:error') viewErrors.push(msg);
      });
      const editErrors = [];
      cEdit.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ws:error') editErrors.push(msg);
      });

      // Viewer tries creating an object -> blocked
      let viewDelta = null;
      docView.once('update', (u) => { viewDelta = u; });
      docView.transact(() => {
        const m = new Y.Map();
        docView.getMap('objects').set('obj_illegal', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_rbac_1', 'obj_illegal', { type: 'rect' }));
      });
      cView.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(viewDelta).toString('base64') }));

      // Editor tries renaming board title -> reverted & forbidden warning
      let renameDelta = null;
      docEdit.once('update', (u) => { renameDelta = u; });
      docEdit.transact(() => {
        docEdit.getMap('meta').set('name', 'Hacked Title');
      });
      cEdit.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(renameDelta).toString('base64') }));

      await new Promise((r) => setTimeout(r, 60));

      assert.equal(viewErrors[0]?.code, 'FORBIDDEN');
      assert.equal(srv.roomManager.getRoomObjectsSnapshot('b_rbac_1').length, 0);
      assert.equal(editErrors[0]?.code, 'FORBIDDEN');
      const syncDoc = new Y.Doc();
      Y.applyUpdate(syncDoc, new Uint8Array(Buffer.from(srv.roomManager.getEncodedSyncState('b_rbac_1'), 'base64')));
      assert.equal(syncDoc.getMap('meta').get('name'), 'Protected Board');
      syncDoc.destroy();

      cView.ws.close();
      cEdit.ws.close();
      reportCase('TC_CRDT_004', 'realtime.rooms', 'Block viewer writes & protect owner-only board rename in CRDT layer', `viewErr=${viewErrors[0]?.code}, editErr=${editErrors[0]?.code}`);
    } finally {
      docView.destroy();
      docEdit.destroy();
      await srv.stop();
    }
  });

  test('TC_CRDT_005 | Dirty CRDT upserts, deletes, and background edits flush transactionally to MySQL', async () => {
    const executedSql = [];
    mockPoolController.onQuery(async (sql, params) => {
      executedSql.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('FROM boards')) return [[{ name: 'Persist Board', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_objects')) return [[]];
      return [{ affectedRows: 1 }];
    });

    const mgr = createRoomManager({ flushDebounceMs: 25, idleEvictMs: 5000 });
    await mgr.acquireRoom('b_persist_1');

    const local = new Y.Doc();
    Y.applyUpdate(local, new Uint8Array(Buffer.from(mgr.getEncodedSyncState('b_persist_1'), 'base64')));

    let u1 = null;
    local.once('update', (u) => { u1 = u; });
    local.transact(() => {
      const m = new Y.Map();
      local.getMap('objects').set('obj_p1', m);
      writeObjectToYMap(m, sanitizeCrdtObject('b_persist_1', 'obj_p1', { type: 'sticky', x: 10, y: 20, text: 'Save Me' }));
      local.getMap('meta').set('bgColor', '#ECFDF5');
    });
    await mgr.applyClientUpdate('b_persist_1', Buffer.from(u1).toString('base64'), { userId: 'u_1', role: 'editor' });

    const flushRes1 = await mgr.flushRoom('b_persist_1');
    assert.equal(flushRes1.upserted, 1);
    assert.equal(flushRes1.metaUpdated, 1);
    assert.ok(executedSql.some((q) => q.sql.includes('INSERT INTO board_objects') && q.sql.includes('ON DUPLICATE KEY UPDATE')));
    assert.ok(executedSql.some((q) => q.sql.includes('UPDATE boards SET bg_color = ?')));

    // Now delete obj_p1 and verify DELETE flush
    let u2 = null;
    local.once('update', (u) => { u2 = u; });
    local.transact(() => {
      local.getMap('objects').delete('obj_p1');
    });
    await mgr.applyClientUpdate('b_persist_1', Buffer.from(u2).toString('base64'), { userId: 'u_1', role: 'editor' });
    const flushRes2 = await mgr.flushRoom('b_persist_1');
    assert.equal(flushRes2.deleted, 1);
    assert.ok(executedSql.some((q) => q.sql.includes('DELETE FROM board_objects WHERE board_id = ? AND id IN')));

    local.destroy();
    await mgr.shutdown();
    reportCase('TC_CRDT_005', 'realtime.sync', 'Transactional MySQL flush for upserts, deletes, and metadata', JSON.stringify({ flushRes1, flushRes2 }));
  });

  test('TC_CRDT_006 | REST mutations propagate into active Yjs rooms and broadcast deltas to connected sockets', async () => {
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ name: 'REST Sync Board', bgColor: '#F8FAFC' }]];
      return [[]];
    });
    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) {
        return [[{ id: 'u_1', name: 'Ava', email: 'a@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'viewer' }]];
      return [[]];
    });

    const srv = await startCrdtServer();
    const clientDoc = new Y.Doc();
    try {
      const client = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_rest_1?token=tok_v`);
      Y.applyUpdate(clientDoc, new Uint8Array(Buffer.from(client.initialSync.state, 'base64')));

      const received = [];
      client.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'yjs:update') {
          received.push(msg);
          Y.applyUpdate(clientDoc, new Uint8Array(Buffer.from(msg.update, 'base64')));
        }
      });

      // Safe no-op on inactive room
      const inactive = srv.roomManager.applyRestMutation('b_inactive', { deleteIds: ['x'] });
      assert.equal(inactive, null);

      // Broadcast REST object creation into active room
      srv.roomManager.applyRestMutation('b_rest_1', {
        upsertObjects: [{ id: 'obj_rest_1', type: 'rect', x: 40, y: 50, w: 200, h: 120, text: 'Via REST' }],
        metaPatch: { bgColor: '#FEF9C3' },
      });
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(received.length, 1);
      assert.equal(received[0].originUserId, 'rest');
      assert.equal(clientDoc.getMap('objects').get('obj_rest_1').get('text'), 'Via REST');
      assert.equal(clientDoc.getMap('meta').get('bgColor'), '#FEF9C3');

      client.ws.close();
      reportCase('TC_CRDT_006', 'realtime.rooms', 'REST mutations sync live into active Yjs rooms', `received=${received.length}, text=${clientDoc.getMap('objects').get('obj_rest_1').get('text')}`);
    } finally {
      clientDoc.destroy();
      await srv.stop();
    }
  });

  test('TC_CRDT_007 | Live access updates immediately enforce new role on active sockets and disconnect removed users', async () => {
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Live Access Board', bgColor: '#F8FAFC' }]];
      return [[]];
    });
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_user')) {
          return [[{ id: 'u_live', name: 'Live User', email: 'live@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
        }
        return [[{ id: 'u_owner', name: 'Owner', email: 'owner@mirro.app', color: '#16A34A', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) {
        return [[{ role: params[1] === 'u_live' ? 'viewer' : 'owner' }]];
      }
      return [[]];
    });

    const srv = await startCrdtServer();
    const userDoc = new Y.Doc();
    try {
      const userConn = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_live_acl?token=tok_user`);
      const ownerConn = await connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_live_acl?token=tok_owner`);
      Y.applyUpdate(userDoc, new Uint8Array(Buffer.from(userConn.initialSync.state, 'base64')));

      const userMsgs = [];
      const ownerMsgs = [];
      userConn.ws.on('message', (raw) => userMsgs.push(JSON.parse(String(raw))));
      ownerConn.ws.on('message', (raw) => ownerMsgs.push(JSON.parse(String(raw))));

      // 1. Upgrade viewer -> editor live
      const upgradedCount = srv.roomManager.notifyAccessChange('b_live_acl', 'u_live', 'editor');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(upgradedCount, 1);
      assert.ok(userMsgs.some((m) => m.type === 'access:updated' && m.role === 'editor' && m.canEdit === true));
      assert.ok(ownerMsgs.some((m) => m.type === 'presence:role' && m.userId === 'u_live' && m.role === 'editor'));

      // Now the upgraded user can write immediately without reconnecting
      let delta1 = null;
      userDoc.once('update', (u) => { delta1 = u; });
      userDoc.transact(() => {
        const m = new Y.Map();
        userDoc.getMap('objects').set('obj_after_upgrade', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_live_acl', 'obj_after_upgrade', { type: 'sticky', text: 'Allowed!' }));
      });
      userConn.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(delta1).toString('base64') }));
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(srv.roomManager.getRoomObjectsSnapshot('b_live_acl').length, 1);

      // 2. Downgrade editor -> viewer live -> further writes are blocked immediately
      srv.roomManager.notifyAccessChange('b_live_acl', 'u_live', 'viewer');
      await new Promise((r) => setTimeout(r, 30));
      let delta2 = null;
      userDoc.once('update', (u) => { delta2 = u; });
      userDoc.transact(() => {
        const m = new Y.Map();
        userDoc.getMap('objects').set('obj_after_downgrade', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_live_acl', 'obj_after_downgrade', { type: 'rect', text: 'Blocked!' }));
      });
      userConn.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(delta2).toString('base64') }));
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(srv.roomManager.getRoomObjectsSnapshot('b_live_acl').length, 1);
      assert.ok(userMsgs.some((m) => m.type === 'ws:error' && m.code === 'FORBIDDEN'));

      // 3. Remove user live -> receives access:revoked and socket closes with 4003
      const closeInfo = await new Promise((resolve) => {
        userConn.ws.once('close', (code) => resolve({ code }));
        srv.roomManager.notifyAccessChange('b_live_acl', 'u_live', null);
      });
      assert.equal(closeInfo.code, 4003);
      assert.ok(userMsgs.some((m) => m.type === 'access:revoked'));

      ownerConn.ws.close();
      reportCase('TC_CRDT_007', 'realtime.gateway', 'Live role upgrade, downgrade block & revocation kick (4003)', 'upgraded=true, blocked=true, closeCode=4003');
    } finally {
      userDoc.destroy();
      await srv.stop();
    }
  });

  test('TC_SHARE_001 | Share service updates active link roles and notifies live room on member role change, removal, and link upgrade', async () => {
    const events = [];
    defaultRoomManager.setAccessChangeHandler((bId, uId, role) => {
      events.push({ bId, uId, role });
      return 1;
    });

    try {
      // Invalid role rejected with 400
      const bad = await updateShareLink('b_1', 'tok_1', 'u_owner', { role: 'owner' });
      assert.equal(bad.status, 400);

      // Missing/expired link returns 404
      mockPoolController.onQuery(async (sql) => {
        if (sql.includes('UPDATE share_links SET role')) return [{ affectedRows: 0 }];
        return [[]];
      });
      const missing = await updateShareLink('b_1', 'tok_expired', 'u_owner', { role: 'editor' });
      assert.equal(missing.status, 404);

      // Valid update returns refreshed shareLinks with 200
      mockPoolController.onQuery(async (sql) => {
        if (sql.includes('UPDATE share_links SET role')) return [{ affectedRows: 1 }];
        if (sql.includes('FROM share_links')) return [[{ token: 'tok_1', role: 'editor', expiresAt: Date.now() + 60000 }]];
        if (sql.includes('SELECT id FROM users')) return [[{ id: 'u_2' }]];
        if (sql.includes('SELECT role FROM board_members')) return [['viewer'].map((role) => ({ role }))];
        if (sql.includes('FROM board_members bm') && sql.includes('LEFT JOIN users')) return [[{ role: 'editor', email: 'two@mirro.app' }]];
        if (sql.includes('FROM board_members bm')) return [[{ userId: 'u_2', name: 'Two', email: 'two@mirro.app', color: '#2563EB', role: 'editor' }]];
        if (sql.includes('FROM share_links sl')) return [[]];
        return [{ affectedRows: 1 }];
      });
      const updated = await updateShareLink('b_1', 'tok_1', 'u_owner', { role: 'editor' });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.shareLinks[0].role, 'editor');

      // Member role update notifies live room with new role
      const invited = await inviteOrUpdateMember('b_1', 'u_owner', { email: 'two@mirro.app', role: 'editor' });
      assert.equal(invited.status, 200);

      // Member removal notifies live room with null
      const removed = await removeBoardMember('b_1', 'u_2', 'u_owner');
      assert.equal(removed.status, 200);

      // Join via higher-role link upgrades existing viewer and notifies live room
      mockPoolController.onQuery(async (sql) => {
        if (sql.includes('FROM share_links')) {
          return [[{ boardId: 'b_1', role: 'editor', createdBy: 'u_owner', expiresAt: Date.now() + 60000 }]];
        }
        if (sql.includes('SELECT role FROM board_members')) return [[{ role: 'viewer' }]];
        return [{ affectedRows: 1 }];
      });
      const joined = await joinBoardViaShareLink('tok_upgrade', 'u_3');
      assert.equal(joined.status, 200);
      assert.equal(joined.body.role, 'editor');

      assert.deepEqual(events, [
        { bId: 'b_1', uId: 'u_2', role: 'editor' },
        { bId: 'b_1', uId: 'u_2', role: null },
        { bId: 'b_1', uId: 'u_3', role: 'editor' },
      ]);
      reportCase('TC_SHARE_001', 'share.service', 'Update share link role & emit live access notifications', `events=${events.length}`);
    } finally {
      defaultRoomManager.setAccessChangeHandler(null);
    }
  });

  test('TC_CRDT_008 | realtime.sync covers fallback sanitization, meta.name DB flush, empty flush, and rollback re-queue on SQL error', async () => {
    // Sanitizer fallback branches (objId from raw.id, null raw, connector rotation=0, explicit bold/italic)
    assert.equal(sanitizeCrdtObject('b_s', '', null), null);
    const fromRawId = sanitizeCrdtObject('b_s', '', { id: 'obj_from_raw', type: 'connector', isBold: 1, isItalic: 0 });
    assert.equal(fromRawId.id, 'obj_from_raw');
    assert.equal(fromRawId.rotation, 0);

    // yEntryToPlainObject null + plain object + Y.Map no-op rewrite
    assert.equal(yEntryToPlainObject('b_s', 'o1', null), null);
    assert.equal(yEntryToPlainObject('b_s', 'o1', { type: 'rect' }).type, 'rect');
    const tmpDoc = new Y.Doc();
    const ym = new Y.Map();
    tmpDoc.getMap('objects').set('obj_from_raw', ym);
    writeObjectToYMap(ym, fromRawId);
    writeObjectToYMap(ym, fromRawId); // second pass hits unchanged-key branch

    // seedRoomDocFromDb with missing board row + invalid object row + existing non-YMap entry
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[]];
      if (sql.includes('FROM board_objects')) {
        return [[
          { id: 'bad_row', type: 'script' },
          { id: 'obj_seed_valid', type: 'sticky', x: 10, y: 20, w: 200, h: 160 },
        ]];
      }
      return [[]];
    });
    const seedDoc = new Y.Doc();
    seedDoc.getMap('objects').set('obj_seed_valid', 'not-a-ymap');
    const seeded = await seedRoomDocFromDb('b_missing_row', seedDoc);
    assert.equal(seeded.name, '');
    assert.equal(seeded.bgColor, '#F8FAFC');
    assert.equal(seedDoc.getMap('objects').get('obj_seed_valid').get('type'), 'sticky');

    // Empty flush returns zeros immediately
    const emptyDirty = { upserts: new Set(), deletes: new Set(), metaKeys: new Set() };
    assert.deepEqual(await flushDirtyRoomToDb('b_s', seedDoc, emptyDirty), { upserted: 0, deleted: 0, metaUpdated: 0 });

    // Meta name flush + missing upsert clean skip + delete undefined affectedRows fallback + unknown metaKey
    const sqlLog = [];
    mockPoolController.onQuery(async (sql, params) => {
      sqlLog.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('DELETE FROM board_objects')) return [undefined];
      return [{ affectedRows: 1 }];
    });
    const dirtyMeta = {
      upserts: new Set(['non_existent_id', 'obj_seed_valid']),
      deletes: new Set(['obj_gone']),
      metaKeys: new Set(['name', 'bgColor']),
    };
    seedDoc.getMap('meta').set('name', 'Renamed Live Board');
    seedDoc.getMap('meta').set('bgColor', '#EFF6FF');
    // Force explicit boolean/font branches on obj_seed_valid
    const validMap = seedDoc.getMap('objects').get('obj_seed_valid');
    validMap.set('isBold', true);
    validMap.set('isItalic', true);
    validMap.set('flipX', true);
    validMap.set('flipY', true);
    const metaRes = await flushDirtyRoomToDb('b_s', seedDoc, dirtyMeta);
    assert.equal(metaRes.upserted, 1);
    assert.equal(metaRes.deleted, 1);
    assert.equal(metaRes.metaUpdated, 1);
    assert.ok(sqlLog.some((q) => q.sql.includes('bg_color = ?, name = ?')));

    // Whitespace-only name & unknown meta key -> no boards UPDATE executed
    sqlLog.length = 0;
    seedDoc.getMap('meta').set('name', '   ');
    const noMetaRes = await flushDirtyRoomToDb('b_s', seedDoc, {
      upserts: new Set(),
      deletes: new Set(),
      metaKeys: new Set(['name', 'other']),
    });
    assert.equal(noMetaRes.metaUpdated, 0);
    assert.equal(sqlLog.length, 0);

    // Simulated DB failure during transaction triggers rollback and re-queues all dirty keys
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('INSERT INTO board_objects')) {
        throw new Error('Deadlock');
      }
      return [{ affectedRows: 1 }];
    });
    const errDirty = {
      upserts: new Set(['obj_seed_valid']),
      deletes: new Set(['obj_del_retry']),
      metaKeys: new Set(['bgColor']),
    };
    await assert.rejects(() => flushDirtyRoomToDb('b_s', seedDoc, errDirty), /Deadlock/);
    assert.equal(errDirty.upserts.has('obj_seed_valid'), true);
    assert.equal(errDirty.deletes.has('obj_del_retry'), true);
    assert.equal(errDirty.metaKeys.has('bgColor'), true);

    tmpDoc.destroy();
    seedDoc.destroy();
    reportCase('TC_CRDT_008', 'realtime.sync', 'Fallback sanitization, meta.name flush & rollback requeue', 'metaNameFlushed=true, rollbackRequeued=true');
  });
});
