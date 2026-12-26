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

      const ackSeqs = [];
      cA.ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'yjs:update') Y.applyUpdate(docA, new Uint8Array(Buffer.from(msg.update, 'base64')), 'remote');
        if (msg.type === 'yjs:ack') ackSeqs.push(msg.clientSeq);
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
      cA.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(deltaA).toString('base64'), clientSeq: 77 }));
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
      assert.ok(ackSeqs.includes(77));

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

  test('TC_CRDT_009 | 12 concurrent editors and offline/reconnect edits merge cleanly without conflicts', async () => {
    let boardSeedCount = 0;
    const flushedObjectIds = new Set();
    mockPoolController.onQuery(async (sql, params) => {
      if (sql.includes('FROM boards WHERE id')) {
        boardSeedCount += 1;
        return [[{ name: 'Stress 12 Board', bgColor: '#F8FAFC' }]];
      }
      if (sql.includes('FROM board_objects')) return [[]];
      if (sql.includes('INSERT INTO board_objects')) {
        flushedObjectIds.add(params[0]);
      }
      return [{ affectedRows: 1 }];
    });
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        const idx = String(params[0]);
        return [[{
          id: `u_stress_${idx.slice(0, 8)}`,
          name: `Editor ${idx.slice(0, 4)}`,
          email: `${idx.slice(0, 8)}@mirro.app`,
          color: '#2563EB',
          expires_at: Date.now() + 60000,
        }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'editor' }]];
      return [[]];
    });

    const EDITOR_COUNT = 12;
    const srv = await startCrdtServer({ flushDebounceMs: 30 });
    const docs = Array.from({ length: EDITOR_COUNT }, () => new Y.Doc());
    const conns = [];

    function snapshotObjects(doc) {
      const out = {};
      const map = doc.getMap('objects');
      for (const id of [...map.keys()].sort()) {
        const entry = map.get(id);
        out[id] = entry instanceof Y.Map ? entry.toJSON() : entry;
      }
      return out;
    }

    function wireClientUpdates(ws, doc) {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'yjs:update' && msg.update) {
          Y.applyUpdate(doc, new Uint8Array(Buffer.from(msg.update, 'base64')), 'remote');
        }
      });
    }

    function sendLocalUpdate(ws, doc, mutator) {
      let delta = null;
      const capture = (u) => { delta = u; };
      doc.on('update', capture);
      try {
        doc.transact(mutator);
      } finally {
        doc.off('update', capture);
      }
      if (delta) {
        ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(delta).toString('base64') }));
      }
    }

    try {
      // 1. All 12 editors connect at the exact same time -> single shared DB seed
      const connected = await Promise.all(
        Array.from({ length: EDITOR_COUNT }, (_, i) => connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_stress_12?token=tok_s_${i}`)),
      );
      for (let i = 0; i < EDITOR_COUNT; i += 1) {
        conns.push(connected[i]);
        Y.applyUpdate(docs[i], new Uint8Array(Buffer.from(connected[i].initialSync.state, 'base64')), 'remote');
        wireClientUpdates(connected[i].ws, docs[i]);
      }
      assert.equal(boardSeedCount, 1);
      assert.equal(srv.gateway.getRoomStats().boards.b_stress_12, 12);

      // 2. Editor 0 creates a shared sticky note synced to all 12 editors
      sendLocalUpdate(conns[0].ws, docs[0], () => {
        const m = new Y.Map();
        docs[0].getMap('objects').set('obj_shared', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_stress_12', 'obj_shared', {
          type: 'sticky',
          x: 100,
          y: 100,
          w: 220,
          h: 180,
          text: 'Shared',
          color: '#FEF08A',
        }));
      });
      await new Promise((r) => setTimeout(r, 60));

      // 3. All 12 editors emit updates simultaneously:
      //    - Editors 0..11 each create their own distinct object
      //    - Editor 1 updates obj_shared.color while Editor 2 updates obj_shared.x concurrently
      for (let i = 0; i < EDITOR_COUNT; i += 1) {
        sendLocalUpdate(conns[i].ws, docs[i], () => {
          const id = `obj_e_${i}`;
          const m = new Y.Map();
          docs[i].getMap('objects').set(id, m);
          writeObjectToYMap(m, sanitizeCrdtObject('b_stress_12', id, {
            type: 'rect',
            x: 50 + i * 30,
            y: 200,
            w: 140,
            h: 90,
            text: `Note ${i}`,
          }));
          if (i === 1) docs[i].getMap('objects').get('obj_shared').set('color', '#BBF7D0');
          if (i === 2) docs[i].getMap('objects').get('obj_shared').set('x', 480);
        });
      }
      await new Promise((r) => setTimeout(r, 100));

      const expectedAfterWave1 = snapshotObjects(docs[0]);
      assert.equal(Object.keys(expectedAfterWave1).length, 13);
      assert.equal(expectedAfterWave1.obj_shared.color, '#BBF7D0');
      assert.equal(expectedAfterWave1.obj_shared.x, 480);
      for (let i = 1; i < EDITOR_COUNT; i += 1) {
        assert.deepEqual(snapshotObjects(docs[i]), expectedAfterWave1);
      }

      // 4. Editors 10 & 11 disconnect, make offline edits while Editors 0..9 continue editing online, then reconnect & merge
      const sv10 = Y.encodeStateVector(docs[10]);
      const sv11 = Y.encodeStateVector(docs[11]);
      await Promise.all([
        new Promise((r) => { conns[10].ws.once('close', r); conns[10].ws.close(); }),
        new Promise((r) => { conns[11].ws.once('close', r); conns[11].ws.close(); }),
      ]);

      // Online edit while 10 & 11 are offline
      sendLocalUpdate(conns[3].ws, docs[3], () => {
        const m = new Y.Map();
        docs[3].getMap('objects').set('obj_while_offline', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_stress_12', 'obj_while_offline', {
          type: 'sticky',
          x: 600,
          y: 120,
          text: 'Created While Peers Offline',
        }));
      });
      await new Promise((r) => setTimeout(r, 50));

      // Offline edits queued on 10 & 11
      docs[10].transact(() => {
        const m = new Y.Map();
        docs[10].getMap('objects').set('obj_offline_10', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_stress_12', 'obj_offline_10', {
          type: 'ellipse',
          x: 320,
          y: 420,
          text: 'Offline 10',
        }));
      });
      docs[11].transact(() => {
        docs[11].getMap('objects').get('obj_shared').set('y', 340);
        const m = new Y.Map();
        docs[11].getMap('objects').set('obj_offline_11', m);
        writeObjectToYMap(m, sanitizeCrdtObject('b_stress_12', 'obj_offline_11', {
          type: 'sticky',
          x: 520,
          y: 420,
          text: 'Offline 11',
        }));
      });
      const offlineDelta10 = Y.encodeStateAsUpdate(docs[10], sv10);
      const offlineDelta11 = Y.encodeStateAsUpdate(docs[11], sv11);

      // Reconnect 10 & 11 -> receive missed server sync + flush buffered offline deltas
      const [re10, re11] = await Promise.all([
        connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_stress_12?token=tok_s_10`),
        connectClientAndSync(`${srv.baseWsUrl}/ws/boards/b_stress_12?token=tok_s_11`),
      ]);
      conns[10] = re10;
      conns[11] = re11;
      Y.applyUpdate(docs[10], new Uint8Array(Buffer.from(re10.initialSync.state, 'base64')), 'remote');
      Y.applyUpdate(docs[11], new Uint8Array(Buffer.from(re11.initialSync.state, 'base64')), 'remote');
      wireClientUpdates(re10.ws, docs[10]);
      wireClientUpdates(re11.ws, docs[11]);

      re10.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(offlineDelta10).toString('base64') }));
      re11.ws.send(JSON.stringify({ type: 'yjs:update', update: Buffer.from(offlineDelta11).toString('base64') }));
      await new Promise((r) => setTimeout(r, 100));

      // All 12 editors and server must converge identically with all 16 objects & merged fields
      const finalSnap = snapshotObjects(docs[0]);
      assert.equal(Object.keys(finalSnap).length, 16);
      assert.equal(finalSnap.obj_shared.x, 480);
      assert.equal(finalSnap.obj_shared.y, 340);
      assert.equal(finalSnap.obj_shared.color, '#BBF7D0');
      assert.equal(finalSnap.obj_while_offline.text, 'Created While Peers Offline');
      assert.equal(finalSnap.obj_offline_10.text, 'Offline 10');
      assert.equal(finalSnap.obj_offline_11.text, 'Offline 11');
      for (let i = 1; i < EDITOR_COUNT; i += 1) {
        assert.deepEqual(snapshotObjects(docs[i]), finalSnap);
      }

      const flushRes = await srv.roomManager.flushRoom('b_stress_12');
      assert.ok(flushRes.upserted >= 1 || flushedObjectIds.size === 16);

      for (const c of conns) {
        if (c.ws.readyState <= 1) c.ws.close();
      }
      reportCase(
        'TC_CRDT_009',
        'realtime.rooms + gateway',
        '12 concurrent editors & offline/reconnect edits converge with zero conflicts',
        `editors=${EDITOR_COUNT}, convergedObjects=${Object.keys(finalSnap).length}, seeds=${boardSeedCount}`,
      );
    } finally {
      for (const d of docs) d.destroy();
      await srv.stop();
    }
  });

  test('TC_CRDT_010 | Realtime WebSocket creates, edits, deletes, and background updates record activity logs', async () => {
    const loggedActions = [];
    mockPoolController.onQuery(async (sql, params) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Live Collab Board', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_objects')) return [[]];
      if (sql.includes('INSERT INTO activity_logs')) {
        loggedActions.push({
          boardId: params[1],
          userId: params[2],
          action: params[3],
          details: params[4],
        });
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    });

    const mgr = createRoomManager({ flushDebounceMs: 20, idleEvictMs: 5000 });
    await mgr.acquireRoom('b_log_1');

    const localDoc = new Y.Doc();
    Y.applyUpdate(localDoc, new Uint8Array(Buffer.from(mgr.getEncodedSyncState('b_log_1'), 'base64')));

    // 1. Editor creates a sticky note
    let u1 = null;
    localDoc.once('update', (u) => { u1 = u; });
    localDoc.transact(() => {
      const m = new Y.Map();
      localDoc.getMap('objects').set('obj_note_1', m);
      writeObjectToYMap(m, sanitizeCrdtObject('b_log_1', 'obj_note_1', {
        type: 'sticky',
        x: 100,
        y: 100,
        text: 'Initial Note',
      }));
    });
    await mgr.applyClientUpdate('b_log_1', Buffer.from(u1).toString('base64'), { userId: 'u_alice', role: 'editor' });
    await mgr.flushRoom('b_log_1');

    assert.ok(loggedActions.some((a) => a.action === 'object.added' && a.userId === 'u_alice' && a.details.includes('Initial Note')));

    // 2. Editor edits text and moves note, and updates background color
    let u2 = null;
    localDoc.once('update', (u) => { u2 = u; });
    localDoc.transact(() => {
      localDoc.getMap('objects').get('obj_note_1').set('text', 'Updated Live Text');
      localDoc.getMap('objects').get('obj_note_1').set('x', 250);
      localDoc.getMap('meta').set('bgColor', '#ECFDF5');
    });
    await mgr.applyClientUpdate('b_log_1', Buffer.from(u2).toString('base64'), { userId: 'u_alice', role: 'editor' });
    await mgr.flushRoom('b_log_1');

    assert.ok(loggedActions.some((a) => a.action === 'object.updated' && a.userId === 'u_alice' && a.details.includes('Updated Live Text')));
    assert.ok(loggedActions.some((a) => a.action === 'board.background' && a.userId === 'u_alice' && a.details.includes('#ECFDF5')));

    // 3. Editor deletes note
    let u3 = null;
    localDoc.once('update', (u) => { u3 = u; });
    localDoc.transact(() => {
      localDoc.getMap('objects').delete('obj_note_1');
    });
    await mgr.applyClientUpdate('b_log_1', Buffer.from(u3).toString('base64'), { userId: 'u_alice', role: 'editor' });
    await mgr.flushRoom('b_log_1');

    assert.ok(loggedActions.some((a) => a.action === 'object.deleted' && a.userId === 'u_alice'));

    localDoc.destroy();
    await mgr.shutdown();
    reportCase(
      'TC_CRDT_010',
      'realtime.rooms',
      'Realtime WebSocket creates, edits, deletes, and background updates record activity logs',
      `logged=${loggedActions.length}`,
    );
  });

  test('TC_CRDT_011 | Duplicate rename guard, replacement field diffing, and pre-eviction flush preserve state and logs', async () => {
    const loggedActions = [];
    let failNextInsert = true;
    mockPoolController.onQuery(async (sql, params) => {
      if (sql.includes('FROM boards')) return [[{ name: 'Guard Board', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_objects')) return [[]];
      if (sql.includes('INSERT INTO board_objects')) {
        if (failNextInsert) {
          failNextInsert = false;
          throw new Error('Transient DB blip');
        }
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO activity_logs')) {
        loggedActions.push({ action: params[3], details: params[4] });
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    });

    const mgr = createRoomManager({ flushDebounceMs: 500, idleEvictMs: 40 });
    await mgr.acquireRoom('b_guard_1');

    const localDoc = new Y.Doc();
    Y.applyUpdate(localDoc, new Uint8Array(Buffer.from(mgr.getEncodedSyncState('b_guard_1'), 'base64')));

    // 1. Owner submits unchanged board name -> no duplicate board.renamed log
    let uSameName = null;
    localDoc.once('update', (u) => { uSameName = u; });
    localDoc.transact(() => {
      localDoc.getMap('meta').set('name', 'Guard Board');
    });
    const sameRes = await mgr.applyClientUpdate('b_guard_1', Buffer.from(uSameName).toString('base64'), { userId: 'u_owner', role: 'owner' });
    assert.equal(sameRes.revertedName, false);
    await mgr.flushRoom('b_guard_1');
    assert.equal(loggedActions.filter((l) => l.action === 'board.renamed').length, 0);

    // 2. Create note, replace top-level Y.Map entry to change text, verify field diff log
    let uCreate = null;
    localDoc.once('update', (u) => { uCreate = u; });
    localDoc.transact(() => {
      const m = new Y.Map();
      localDoc.getMap('objects').set('obj_rep', m);
      writeObjectToYMap(m, sanitizeCrdtObject('b_guard_1', 'obj_rep', { type: 'sticky', x: 10, y: 10, text: 'Before' }));
    });
    // Temporarily disable transient error for initial create
    failNextInsert = false;
    await mgr.applyClientUpdate('b_guard_1', Buffer.from(uCreate).toString('base64'), { userId: 'u_owner', role: 'owner' });
    await mgr.flushRoom('b_guard_1');

    let uReplace = null;
    localDoc.once('update', (u) => { uReplace = u; });
    localDoc.transact(() => {
      const m = new Y.Map();
      localDoc.getMap('objects').set('obj_rep', m);
      writeObjectToYMap(m, sanitizeCrdtObject('b_guard_1', 'obj_rep', { type: 'sticky', x: 10, y: 10, text: 'After' }));
    });
    await mgr.applyClientUpdate('b_guard_1', Buffer.from(uReplace).toString('base64'), { userId: 'u_owner', role: 'owner' });
    await mgr.flushRoom('b_guard_1');
    assert.ok(loggedActions.some((l) => l.action === 'object.updated' && l.details === 'Updated sticky note' && !l.details.includes('obj_rep')));

    // 3. Re-arm transient error, disconnect last socket so initial flush fails, then verify eviction retries & flushes before deleting room
    const fakeWs = { id: 'ws_1' };
    await mgr.addSocketToRoom('b_guard_1', fakeWs);
    let uFinal = null;
    localDoc.once('update', (u) => { uFinal = u; });
    localDoc.transact(() => {
      localDoc.getMap('objects').get('obj_rep').set('text', 'Retry Saved');
    });
    failNextInsert = true;
    await mgr.applyClientUpdate('b_guard_1', Buffer.from(uFinal).toString('base64'), { userId: 'u_owner', role: 'owner' });
    await mgr.releaseRoomSocket('b_guard_1', fakeWs);

    // Room must wait for retry flush and only evict after saving successfully
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(mgr.getRoomStats().roomCount, 0);
    assert.ok(loggedActions.some((l) => l.action === 'object.updated' && l.details.includes('Retry Saved')));

    localDoc.destroy();
    await mgr.shutdown();
    reportCase('TC_CRDT_011', 'realtime.rooms', 'Duplicate rename guard, replacement field diff & pre-eviction flush retry', `logs=${loggedActions.length}`);
  });
});
