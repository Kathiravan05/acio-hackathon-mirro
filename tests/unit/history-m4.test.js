// Unit & performance tests for M4 Persistence & Version History:
// - Snapshot + incremental Yjs update seeding (and SQL fallback)
// - Compaction & automatic compaction threshold inside realtime room manager
// - Version creation, listing, pruning, and safe reversible restore
// - 2,000-object load/encode/decode/seed benchmark (< 2000ms) + renderer pan perf guard
// Run via: npm test  or  node --test tests/unit/history-m4.test.js
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import express from 'express';
import * as Y from 'yjs';
import { hashToken } from '../../src/utils/crypto.js';
import {
  mockPoolController,
  registerMockDbHook,
  ROOT_DIR,
  reportCase,
} from '../setup/test-setup.js';

registerMockDbHook();
const { seedRoomDocFromDb, writeObjectToYMap } = await import('../../src/modules/realtime/realtime.sync.js');
const { createRoomManager, defaultRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js');
const {
  createBoardVersion,
  getBoardVersionHistory,
  compactBoard,
  restoreBoardVersion,
} = await import('../../src/modules/history/history.service.js');
const { pruneOldVersions } = await import('../../src/modules/history/history.model.js');
const { default: historyRoutes } = await import('../../src/modules/history/history.routes.js');

function buildDocWithObjects(boardId, objects, meta = { name: 'Roadmap', bgColor: '#F8FAFC' }) {
  const doc = new Y.Doc();
  doc.transact(() => {
    const metaMap = doc.getMap('meta');
    metaMap.set('name', meta.name);
    metaMap.set('bgColor', meta.bgColor);
    const objectsMap = doc.getMap('objects');
    for (const obj of objects) {
      const m = new Y.Map();
      objectsMap.set(obj.id, m);
      writeObjectToYMap(m, { boardId, ...obj });
    }
  });
  return doc;
}

function makeSampleObject(i, overrides = {}) {
  return {
    id: `obj_${i}`,
    type: i % 3 === 0 ? 'sticky' : i % 3 === 1 ? 'rect' : 'ellipse',
    x: (i % 50) * 260,
    y: Math.floor(i / 50) * 210,
    w: 220,
    h: 160,
    text: `Note #${i} planning item`,
    color: i % 2 === 0 ? '#FEF08A' : '#BFDBFE',
    rotation: 0,
    textColor: '#0F172A',
    fontFamily: 'sans',
    fontSize: 0,
    isBold: false,
    isItalic: false,
    bgColor: null,
    flipX: false,
    flipY: false,
    textAlign: '',
    textVAlign: '',
    zIndex: i,
    ...overrides,
  };
}

beforeEach(async () => {
  mockPoolController.reset();
  await defaultRoomManager.shutdown();
});

describe('M4 Persistence, Version History & 2,000-Object Scale Checks', () => {
  test('TC_M4_001 | seedRoomDocFromDb restores fast from compacted snapshot + newer updates and falls back safely', async () => {
    const baseDoc = buildDocWithObjects('b_m4', [makeSampleObject(1, { text: 'v1' })], {
      name: 'Sprint Board',
      bgColor: '#EFF6FF',
    });
    const snapBlob = Buffer.from(Y.encodeStateAsUpdate(baseDoc));

    let incDelta = null;
    baseDoc.on('update', (u) => {
      incDelta = u;
    });
    baseDoc.transact(() => {
      const objectsMap = baseDoc.getMap('objects');
      objectsMap.get('obj_1').set('text', 'v2-after-snap');
      const m2 = new Y.Map();
      objectsMap.set('obj_2', m2);
      writeObjectToYMap(m2, { boardId: 'b_m4', ...makeSampleObject(2, { text: 'added-in-delta' }) });
    });
    const updateBlob = Buffer.from(incDelta);
    baseDoc.destroy();

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards WHERE id = ?')) {
        return [[{ name: 'Sprint Board Renamed', bgColor: '#EFF6FF' }]];
      }
      if (sql.includes('FROM board_snapshots')) {
        return [[{ boardId: 'b_m4', seqNum: 5, stateBlob: snapBlob, objectCount: 1, byteSize: snapBlob.length, updatedAt: Date.now() }]];
      }
      if (sql.includes('FROM board_updates')) {
        return [[{ id: 10, seqNum: 7, updateBlob, byteSize: updateBlob.length, createdAt: Date.now() }]];
      }
      return [[]];
    });

    const seededDoc = new Y.Doc();
    const res = await seedRoomDocFromDb('b_m4', seededDoc);
    assert.equal(res.fromSnapshot, true);
    assert.equal(res.seqNum, 7);
    assert.equal(res.name, 'Sprint Board Renamed');
    assert.equal(seededDoc.getMap('objects').size, 2);
    assert.equal(seededDoc.getMap('objects').get('obj_1').get('text'), 'v2-after-snap');
    assert.equal(seededDoc.getMap('objects').get('obj_2').get('text'), 'added-in-delta');
    seededDoc.destroy();

    // Corrupt snapshot falls back cleanly to board_objects
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Fallback Board', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_snapshots')) {
        return [[{ boardId: 'b_m4', seqNum: 1, stateBlob: Buffer.from([255, 255, 255]), objectCount: 1, byteSize: 3, updatedAt: Date.now() }]];
      }
      if (sql.includes('FROM board_objects')) {
        return [[makeSampleObject(9, { text: 'from-sql-fallback' })]];
      }
      return [[]];
    });

    const fallbackDoc = new Y.Doc();
    const fbRes = await seedRoomDocFromDb('b_m4', fallbackDoc);
    assert.equal(fbRes.fromSnapshot, false);
    assert.equal(fbRes.seqNum, 0);
    assert.equal(fallbackDoc.getMap('objects').get('obj_9').get('text'), 'from-sql-fallback');
    fallbackDoc.destroy();

    reportCase('TC_M4_001', 'M4 Persistence', 'Snapshot fast-path replay + corrupt snapshot SQL fallback', 'fromSnapshot=true, seqNum=7, fallback=ok');
  });

  test('TC_M4_002 | compactBoard persists merged snapshot, prunes deltas, and resets active room counters', async () => {
    const executed = [];
    mockPoolController.onQuery(async (sql, params) => {
      executed.push({ sql, params });
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Board A', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_objects')) return [[]];
      if (sql.includes('FROM board_snapshots')) return [[{ boardId: 'b_cmp', seqNum: 4, stateBlob: null, objectCount: 0, byteSize: 0, updatedAt: 0 }]];
      if (sql.includes('COUNT(*) AS cnt')) return [[{ cnt: 12, totalBytes: 4096, maxSeq: 16 }]];
      if (sql.includes('DELETE FROM board_updates')) return [{ affectedRows: 12 }];
      return [{ affectedRows: 1 }];
    });

    const roomMgr = createRoomManager({ flushDebounceMs: 5000, idleEvictMs: 5000 });
    await roomMgr.acquireRoom('b_cmp');
    const delta = roomMgr.applyRestMutation('b_cmp', { upsertObjects: [makeSampleObject(1, { text: 'Persist me' })] });
    assert.ok(delta);
    await roomMgr.flushRoom('b_cmp');
    assert.equal(roomMgr.markRoomCompacted('b_cmp', 17), true);
    const stats = roomMgr.getRoomStats();
    assert.equal(stats.boards.b_cmp.seqNum, 17);
    assert.equal(stats.boards.b_cmp.updatesSinceCompact, 0);
    await roomMgr.shutdown();

    // Also test compactBoard service entry point end-to-end
    const cmpRes = await compactBoard('b_cmp');
    assert.equal(cmpRes.status, 200);
    assert.equal(cmpRes.body.ok, true);
    assert.equal(cmpRes.body.compaction.seqNum, 17);
    assert.equal(cmpRes.body.compaction.prunedUpdates, 12);
    assert.ok(executed.some((q) => q.sql.includes('INSERT INTO board_snapshots')));

    reportCase('TC_M4_002', 'M4 Compaction', 'Snapshot compaction merges state, prunes updates, resets room seq', 'seqNum=17, pruned=12');
  });

  test('TC_M4_003 | createBoardVersion, getBoardVersionHistory, and pruneOldVersions enforce cap cleanly', async () => {
    const insertedVersions = [];
    let prunedIds = [];
    mockPoolController.onQuery(async (sql, params) => {
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Design Jam', bgColor: '#FFFFFF' }]];
      if (sql.includes('FROM board_objects')) return [[makeSampleObject(1), makeSampleObject(2)]];
      if (sql.includes('INSERT INTO board_versions')) {
        insertedVersions.push(params);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('FROM board_versions v')) {
        return [[{
          id: 'ver_1',
          boardId: 'b_ver',
          label: 'Before review',
          source: 'manual',
          objectCount: 2,
          byteSize: 240,
          createdBy: 'u_1',
          createdByName: 'Ava',
          createdAt: Date.now(),
        }]];
      }
      if (sql.includes('SELECT id FROM board_versions')) {
        return [Array.from({ length: 35 }, (_, idx) => ({ id: `ver_${idx}` }))];
      }
      if (sql.includes('DELETE FROM board_versions')) {
        prunedIds = params.slice(1);
        return [{ affectedRows: prunedIds.length }];
      }
      if (sql.includes('COUNT(*) AS cnt')) return [[{ cnt: 3, totalBytes: 512, maxSeq: 8 }]];
      if (sql.includes('FROM board_snapshots')) return [[{ boardId: 'b_ver', seqNum: 5, stateBlob: null, objectCount: 2, byteSize: 300, updatedAt: Date.now() }]];
      return [[]];
    });

    const created = await createBoardVersion('b_ver', 'u_1', { label: '  Before   review  ', source: 'manual' });
    assert.equal(created.status, 201);
    assert.equal(created.body.version.label, 'Before review');
    assert.equal(created.body.version.objectCount, 2);
    assert.equal(insertedVersions.length, 1);

    const historyRes = await getBoardVersionHistory('b_ver');
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.body.versions.length, 1);
    assert.equal(historyRes.body.compaction.pendingUpdates, 3);
    assert.equal(historyRes.body.compaction.snapshotSeq, 5);

    const pruned = await pruneOldVersions('b_ver', 30);
    assert.equal(pruned, 5);
    assert.equal(prunedIds.length, 5);

    reportCase('TC_M4_003', 'M4 Versions', 'Save version, list metadata + compaction stats, and prune cap', 'saved=1, pruned=5');
  });

  test('TC_M4_004 | restoreBoardVersion handles 404/422, creates safety backup, and broadcasts live room delta', async () => {
    // 404 missing version
    mockPoolController.onQuery(async () => [[]]);
    const notFound = await restoreBoardVersion('b_res', 'missing', 'u_1');
    assert.equal(notFound.status, 404);

    // 422 corrupt blob
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM board_versions')) {
        return [[{ id: 'ver_bad', boardId: 'b_res', label: 'Corrupt', source: 'manual', stateBlob: Buffer.from([128, 255, 255]), objectCount: 1, byteSize: 3, createdBy: 'u_1', createdAt: Date.now() }]];
      }
      return [[]];
    });
    const corrupt = await restoreBoardVersion('b_res', 'ver_bad', 'u_1');
    assert.equal(corrupt.status, 422);

    // Valid restore with live WebSocket broadcast
    const targetDoc = buildDocWithObjects('b_res', [makeSampleObject(1, { text: 'Restored v1' })], {
      name: 'Original Title',
      bgColor: '#FEF9C3',
    });
    const targetBlob = Buffer.from(Y.encodeStateAsUpdate(targetDoc));
    targetDoc.destroy();

    const broadcasted = [];
    defaultRoomManager.setBroadcastHandler((bId, payload) => {
      broadcasted.push({ bId, payload });
    });

    const queries = [];
    mockPoolController.onQuery(async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Current Title', bgColor: '#FFFFFF' }]];
      if (sql.includes('FROM board_objects')) return [[makeSampleObject(1, { text: 'Current edited' }), makeSampleObject(2, { text: 'Extra note' })]];
      if (sql.includes('FROM board_versions')) {
        return [[{
          id: 'ver_good',
          boardId: 'b_res',
          label: 'Milestone Checkpoint',
          source: 'manual',
          stateBlob: targetBlob,
          objectCount: 1,
          byteSize: targetBlob.length,
          createdBy: 'u_1',
          createdAt: Date.now(),
        }]];
      }
      if (sql.includes('COUNT(*) AS cnt')) return [[{ cnt: 2, totalBytes: 200, maxSeq: 9 }]];
      if (sql.includes('FROM board_snapshots')) return [[]];
      return [{ affectedRows: 1 }];
    });

    const room = await defaultRoomManager.acquireRoom('b_res');
    room.sockets.add({ id: 'mock_ws' });
    assert.equal(room.ydoc.getMap('objects').size, 2);

    const restored = await restoreBoardVersion('b_res', 'ver_good', 'u_1');
    assert.equal(restored.status, 200);
    assert.equal(restored.body.ok, true);
    assert.equal(restored.body.objectCount, 1);
    assert.equal(restored.body.boardName, 'Original Title');
    assert.equal(restored.body.bgColor, '#FEF9C3');
    assert.ok(queries.some((q) => q.sql.includes('INSERT INTO board_versions')));
    assert.ok(queries.some((q) => q.sql.includes('DELETE FROM board_objects WHERE board_id = ?')));
    assert.ok(queries.some((q) => q.sql.includes('DELETE FROM board_updates WHERE board_id = ?')));

    // Live Y.Doc room reflects restored state & removed obj_2
    assert.equal(room.ydoc.getMap('objects').size, 1);
    assert.equal(room.ydoc.getMap('objects').get('obj_1').get('text'), 'Restored v1');
    assert.equal(room.ydoc.getMap('meta').get('name'), 'Original Title');
    assert.equal(broadcasted.length, 1);
    assert.equal(broadcasted[0].payload.originUserId, 'restore');
    defaultRoomManager.setBroadcastHandler(null);

    reportCase('TC_M4_004', 'M4 Restore', 'Safe backup + atomic restore + live room WS broadcast', 'status=200, liveObjs=1, broadcasted=1');
  });

  test('TC_M4_005 | 2,000-object Yjs snapshot encode/decode/seed completes under 2,000ms and pan skips O(N^2) occlusion', async () => {
    const startMs = Date.now();
    const objs = Array.from({ length: 2000 }, (_, i) => makeSampleObject(i));
    const srcDoc = buildDocWithObjects('b_2k', objs, { name: 'Scale 2K', bgColor: '#F8FAFC' });
    const snapBlob = Buffer.from(Y.encodeStateAsUpdate(srcDoc));
    srcDoc.destroy();

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Scale 2K', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_snapshots')) {
        return [[{ boardId: 'b_2k', seqNum: 100, stateBlob: snapBlob, objectCount: 2000, byteSize: snapBlob.length, updatedAt: Date.now() }]];
      }
      if (sql.includes('FROM board_updates')) return [[]];
      return [[]];
    });

    const loadStart = Date.now();
    const loadedDoc = new Y.Doc();
    const seeded = await seedRoomDocFromDb('b_2k', loadedDoc);
    const loadMs = Date.now() - loadStart;
    const totalMs = Date.now() - startMs;

    assert.equal(seeded.fromSnapshot, true);
    assert.equal(loadedDoc.getMap('objects').size, 2000);
    assert.ok(loadMs < 2000, `Expected 2,000-object snapshot load < 2000ms, got ${loadMs}ms`);
    loadedDoc.destroy();

    const rendererJs = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'board', 'renderer.js'), 'utf8');
    assert.match(rendererJs, /objects\.length\s*<=\s*250/);
    assert.match(rendererJs, /dragState\?\.mode\s*!==\s*'pan'/);

    reportCase(
      'TC_M4_005',
      'M4 Performance',
      '2,000-object snapshot load <2s + O(N^2) occlusion skipped on large/pan frames',
      `loadMs=${loadMs}ms, totalMs=${totalMs}ms, snapKB=${(snapBlob.length / 1024).toFixed(1)}`,
    );
  });

  test('TC_M4_006 | flushRoom automatically compacts snapshot at the 40-update threshold and resets counters', async () => {
    let updateInserts = 0;
    let snapshotUpserts = 0;
    let updatePrunes = 0;

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Auto Compact', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_objects')) return [[]];
      if (sql.includes('FROM board_snapshots')) return [[]];
      if (sql.includes('INSERT INTO board_updates')) {
        updateInserts += 1;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO board_snapshots')) {
        snapshotUpserts += 1;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('DELETE FROM board_updates')) {
        updatePrunes += 1;
        return [{ affectedRows: 40 }];
      }
      return [{ affectedRows: 1 }];
    });

    const roomMgr = createRoomManager({ flushDebounceMs: 5000, idleEvictMs: 5000 });
    await roomMgr.acquireRoom('b_auto');

    // 39 deltas should append to board_updates without triggering auto-compaction yet
    for (let i = 1; i <= 39; i++) {
      roomMgr.applyRestMutation('b_auto', { upsertObjects: [makeSampleObject(1, { text: `edit-${i}` })] });
    }
    await roomMgr.flushRoom('b_auto');
    assert.equal(updateInserts, 1);
    assert.equal(snapshotUpserts, 0);
    assert.equal(roomMgr.getRoomStats().boards.b_auto.updatesSinceCompact, 39);

    // 40th delta hits COMPACTION_UPDATE_THRESHOLD (40) -> auto-compacts & resets counter
    roomMgr.applyRestMutation('b_auto', { upsertObjects: [makeSampleObject(1, { text: 'edit-40' })] });
    await roomMgr.flushRoom('b_auto');
    assert.equal(updateInserts, 2);
    assert.equal(snapshotUpserts, 1);
    assert.equal(updatePrunes, 1);
    assert.equal(roomMgr.getRoomStats().boards.b_auto.updatesSinceCompact, 0);
    await roomMgr.shutdown();

    reportCase('TC_M4_006', 'M4 Auto-Compaction', 'Auto-compacts at 40 updates, prunes deltas, resets counter', 'at39=0, at40=1');
  });

  test('TC_M4_007 | M4 HTTP routes enforce 401/403 RBAC across viewer, commenter, editor, and owner roles', async () => {
    const tokens = {
      owner: 'tok_owner',
      editor: 'tok_editor',
      commenter: 'tok_commenter',
      viewer: 'tok_viewer',
    };
    const byHash = new Map(
      Object.entries(tokens).map(([role, tok]) => [
        hashToken(tok),
        { id: `u_${role}`, name: role, email: `${role}@mirro.app`, color: '#2563EB', role },
      ]),
    );
    const futureExpiry = Date.now() + 60_000;

    const handleSessionOrRole = async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        const u = byHash.get(params[0]);
        return u ? [[{ id: u.id, name: u.name, email: u.email, color: u.color, expiresAt: futureExpiry }]] : [[]];
      }
      if (sql.includes('FROM board_members')) {
        const role = String(params[1] || '').replace(/^u_/, '');
        return byHash.has(hashToken(tokens[role] || '')) ? [[{ role }]] : [[]];
      }
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'RBAC Board', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_objects')) return [[]];
      if (sql.includes('FROM board_versions v')) return [[]];
      if (sql.includes('FROM board_versions')) return [[]];
      if (sql.includes('FROM board_snapshots')) return [[]];
      if (sql.includes('COUNT(*) AS cnt')) return [[{ cnt: 0, totalBytes: 0, maxSeq: 0 }]];
      if (sql.includes('DELETE FROM board_updates')) return [{ affectedRows: 0 }];
      return [{ affectedRows: 1 }];
    };
    mockPoolController.onQuery(handleSessionOrRole);
    mockPoolController.onExecute(handleSessionOrRole);

    const app = express();
    app.use(express.json());
    app.use(historyRoutes);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const req = (method, route, token, body) => fetch(`${base}${route}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    try {
      // Unauthenticated -> 401
      assert.equal((await req('GET', '/api/boards/b_rbac/versions')).status, 401);
      assert.equal((await req('POST', '/api/boards/b_rbac/versions', null, { label: 'x' })).status, 401);
      assert.equal((await req('POST', '/api/boards/b_rbac/versions/v1/restore')).status, 401);
      assert.equal((await req('POST', '/api/boards/b_rbac/compact')).status, 401);

      // Viewer & Commenter: read OK, mutations/compact 403
      for (const roRole of ['viewer', 'commenter']) {
        const tok = tokens[roRole];
        assert.equal((await req('GET', '/api/boards/b_rbac/versions', tok)).status, 200);
        assert.equal((await req('POST', '/api/boards/b_rbac/versions', tok, { label: 'no' })).status, 403);
        assert.equal((await req('POST', '/api/boards/b_rbac/versions/v1/restore', tok)).status, 403);
        assert.equal((await req('POST', '/api/boards/b_rbac/compact', tok)).status, 403);
      }

      // Editor: save OK (201), restore passes RBAC (404 missing version), compact 403
      assert.equal((await req('POST', '/api/boards/b_rbac/versions', tokens.editor, { label: 'ok' })).status, 201);
      assert.equal((await req('POST', '/api/boards/b_rbac/versions/missing/restore', tokens.editor)).status, 404);
      assert.equal((await req('POST', '/api/boards/b_rbac/compact', tokens.editor)).status, 403);

      // Owner: compact OK (200)
      assert.equal((await req('POST', '/api/boards/b_rbac/compact', tokens.owner)).status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    reportCase('TC_M4_007', 'M4 Route RBAC', 'All 4 M4 endpoints enforce 401 and viewer/editor/owner 403 rules', 'unauth=401, ro=403, editorCompact=403, ownerCompact=200');
  });

  test('TC_M4_008 | History drawer hides Save/Restore controls in read-only mode and renders labels via textContent', async () => {
    const historySrc = fs.readFileSync(path.join(ROOT_DIR, 'public', 'js', 'components', 'history.js'), 'utf8');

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
          attributes: {},
          children: [],
          listeners: {},
          setAttribute(k, v) { this.attributes[k] = String(v); },
          append(...nodes) { this.children.push(...nodes); },
          appendChild(node) { this.children.push(node); return node; },
          addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
          remove() { this.removed = true; },
        };
        allEls.push(el);
        return el;
      }
      const body = makeEl('body');
      const document = {
        body,
        createElement: makeEl,
        querySelector: () => null,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      return { document, allEls };
    }

    async function renderDrawer(canEdit) {
      const { document, allEls } = createFakeDom();
      const ctx = vm.createContext({
        document,
        Date,
        Number,
        String,
        Math,
        encodeURIComponent,
        JSON,
        confirmDialog: async () => false,
        api: async () => ({
          compaction: { hasSnapshot: true, snapshotSeq: 4, snapshotBytes: 2048, pendingUpdates: 2 },
          versions: [{
            id: 'ver_1',
            label: '<img src=x onerror=alert(1)>',
            source: 'manual',
            createdByName: 'Ava',
            objectCount: 5,
            byteSize: 1024,
            createdAt: Date.now(),
          }],
        }),
      });
      vm.runInContext(historySrc, ctx);
      ctx.openHistoryModal({ boardId: 'b_ui', boardName: 'Demo', canEdit, onToast: () => {} });
      await new Promise((resolve) => setTimeout(resolve, 10));
      return allEls;
    }

    const viewerEls = await renderDrawer(false);
    assert.equal(viewerEls.some((e) => e.tagName === 'FORM'), false);
    assert.equal(viewerEls.some((e) => e.textContent === 'Save Version'), false);
    assert.equal(viewerEls.some((e) => e.textContent === 'Restore'), false);
    assert.equal(viewerEls.some((e) => e.textContent === '<img src=x onerror=alert(1)>'), true);
    assert.equal(viewerEls.some((e) => e.textContent.includes('Snapshot #4')), true);

    const editorEls = await renderDrawer(true);
    assert.equal(editorEls.some((e) => e.tagName === 'FORM'), true);
    assert.equal(editorEls.some((e) => e.textContent === 'Save Version'), true);
    assert.equal(editorEls.some((e) => e.textContent === 'Restore'), true);

    reportCase('TC_M4_008', 'M4 History UI', 'Read-only hides Save/Restore; labels stay textContent-safe', 'viewerMutateBtns=0, editorMutateBtns=2');
  });

  test('TC_M4_009 | Post-restore edits survive server restart with continuous Yjs vector clocks and pendingStructs fallback', async () => {
    // Part A: Live room + connected client edit -> restore v1 -> client adds obj_new -> flush -> simulated restart
    const v1Doc = buildDocWithObjects('b_clk', [makeSampleObject(1, { text: 'v1' })], {
      name: 'Clock Board',
      bgColor: '#F8FAFC',
    });
    const v1Blob = Buffer.from(Y.encodeStateAsUpdate(v1Doc));
    v1Doc.destroy();

    const dbState = {
      snapshot: { boardId: 'b_clk', seqNum: 1, stateBlob: v1Blob, objectCount: 1, byteSize: v1Blob.length, updatedAt: Date.now() },
      updates: [],
      objects: [makeSampleObject(1, { text: 'v1' })],
      nextUpdateId: 1,
    };

    const broadcasted = [];
    defaultRoomManager.setBroadcastHandler((bId, payload) => {
      broadcasted.push({ bId, payload });
    });

    mockPoolController.onQuery(async (sql, params) => {
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Clock Board', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_snapshots')) return dbState.snapshot ? [[dbState.snapshot]] : [[]];
      if (sql.includes('FROM board_updates')) {
        const minSeq = Number(params?.[1] || 0);
        return [dbState.updates.filter((u) => u.seqNum > minSeq)];
      }
      if (sql.includes('FROM board_objects')) return [dbState.objects];
      if (sql.includes('FROM board_versions')) {
        return [[{
          id: 'ver_v1',
          boardId: 'b_clk',
          label: 'v1',
          source: 'manual',
          stateBlob: v1Blob,
          objectCount: 1,
          byteSize: v1Blob.length,
          createdBy: 'u_1',
          createdAt: Date.now(),
        }]];
      }
      if (sql.includes('COUNT(*) AS cnt')) {
        const maxSeq = dbState.updates.reduce((m, u) => Math.max(m, u.seqNum), 0);
        return [[{ cnt: dbState.updates.length, totalBytes: 0, maxSeq }]];
      }
      if (sql.includes('INSERT INTO board_snapshots')) {
        const [, seqNum, stateBlob, objectCount, byteSize, updatedAt] = params;
        dbState.snapshot = { boardId: 'b_clk', seqNum, stateBlob: Buffer.from(stateBlob), objectCount, byteSize, updatedAt };
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO board_updates')) {
        const [, seqNum, updateBlob, byteSize, createdAt] = params;
        dbState.updates.push({ id: dbState.nextUpdateId++, seqNum, updateBlob: Buffer.from(updateBlob), byteSize, createdAt });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('DELETE FROM board_updates')) {
        const maxSeq = Number(params?.[1] ?? Number.MAX_SAFE_INTEGER);
        dbState.updates = dbState.updates.filter((u) => u.seqNum > maxSeq);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('DELETE FROM board_objects WHERE board_id = ?')) {
        dbState.objects = [];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO board_objects')) {
        // Track upserted object id & text for fallback assertions (batch rows use 23 params each)
        const stride = 23;
        for (let i = 0; i + stride <= params.length; i += stride) {
          const [id, , , , , , , text] = params.slice(i, i + stride);
          const idx = dbState.objects.findIndex((o) => o.id === id);
          const rec = makeSampleObject(idx >= 0 ? idx + 1 : dbState.objects.length + 1, { id, text });
          if (idx >= 0) dbState.objects[idx] = rec;
          else dbState.objects.push(rec);
        }
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    });

    const room = await defaultRoomManager.acquireRoom('b_clk');
    room.sockets.add({ id: 'ws_client' });

    // Simulate a connected browser client syncing from server, then making an edit (advancing client clock)
    const clientDoc = new Y.Doc();
    Y.applyUpdate(clientDoc, Buffer.from(defaultRoomManager.getEncodedSyncState('b_clk'), 'base64'));
    const clientUpdates = [];
    clientDoc.on('update', (u, origin) => {
      if (origin === 'local') clientUpdates.push(Buffer.from(u).toString('base64'));
    });

    clientDoc.transact(() => {
      clientDoc.getMap('objects').get('obj_1').set('text', 'v2-edited');
    }, 'local');
    const editRes = await defaultRoomManager.applyClientUpdate('b_clk', clientUpdates.shift(), { userId: 'u_1', role: 'owner' });
    assert.equal(editRes.ok, true);
    await defaultRoomManager.flushRoom('b_clk');

    // Restore v1 while room & client are live
    const restoreRes = await restoreBoardVersion('b_clk', 'ver_v1', 'u_1');
    assert.equal(restoreRes.status, 200);
    assert.equal(broadcasted.length, 1);
    assert.equal(broadcasted[0].payload.originUserId, 'restore');

    // Apply broadcast restore delta to connected client (mirrors live browser sync)
    Y.applyUpdate(clientDoc, Buffer.from(broadcasted[0].payload.update, 'base64'), 'remote');
    assert.equal(clientDoc.getMap('objects').get('obj_1').get('text'), 'v1');

    // Snapshot saved during restore MUST preserve the connected client's vector clock
    const snapClockDoc = new Y.Doc();
    Y.applyUpdate(snapClockDoc, new Uint8Array(dbState.snapshot.stateBlob));
    assert.ok(Y.decodeStateVector(Y.encodeStateVector(snapClockDoc)).has(clientDoc.clientID));
    snapClockDoc.destroy();

    // User adds a brand-new object right AFTER restore and flushes
    clientDoc.transact(() => {
      const mNew = new Y.Map();
      clientDoc.getMap('objects').set('obj_new', mNew);
      writeObjectToYMap(mNew, { boardId: 'b_clk', ...makeSampleObject(2, { id: 'obj_new', text: 'added-after-restore' }) });
    }, 'local');
    const postRestoreDelta = clientUpdates.shift();
    const addRes = await defaultRoomManager.applyClientUpdate('b_clk', postRestoreDelta, { userId: 'u_1', role: 'owner' });
    assert.equal(addRes.ok, true);
    await defaultRoomManager.flushRoom('b_clk');
    assert.equal(room.ydoc.getMap('objects').get('obj_new').get('text'), 'added-after-restore');

    // Simulate full server restart: destroy live room & client, seed fresh Y.Doc from DB snapshot + updates
    clientDoc.destroy();
    defaultRoomManager.setBroadcastHandler(null);
    await defaultRoomManager.shutdown();

    const restartedDoc = new Y.Doc();
    const seededAfterRestart = await seedRoomDocFromDb('b_clk', restartedDoc);
    assert.equal(seededAfterRestart.fromSnapshot, true);
    assert.equal(restartedDoc.getMap('objects').get('obj_1').get('text'), 'v1');
    assert.equal(restartedDoc.getMap('objects').get('obj_new')?.get('text'), 'added-after-restore');
    restartedDoc.destroy();

    // Part B: Rescue fallback when an older snapshot + update log has missing Yjs clock ticks (pendingStructs)
    const oldSnap = v1Blob;
    const gappedUpdate = Buffer.from(postRestoreDelta, 'base64');
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards WHERE id = ?')) return [[{ name: 'Clock Board', bgColor: '#F8FAFC' }]];
      if (sql.includes('FROM board_snapshots')) {
        return [[{ boardId: 'b_clk', seqNum: 1, stateBlob: oldSnap, objectCount: 1, byteSize: oldSnap.length, updatedAt: Date.now() }]];
      }
      if (sql.includes('FROM board_updates')) {
        return [[{ id: 99, seqNum: 2, updateBlob: gappedUpdate, byteSize: gappedUpdate.length, createdAt: Date.now() }]];
      }
      if (sql.includes('FROM board_objects')) {
        return [[
          makeSampleObject(1, { id: 'obj_1', text: 'v1' }),
          makeSampleObject(2, { id: 'obj_new', text: 'added-after-restore' }),
        ]];
      }
      return [[]];
    });

    const rescuedDoc = new Y.Doc();
    const rescued = await seedRoomDocFromDb('b_clk', rescuedDoc);
    assert.equal(rescued.fromSnapshot, false);
    assert.equal(rescuedDoc.getMap('objects').get('obj_new')?.get('text'), 'added-after-restore');
    rescuedDoc.destroy();

    reportCase(
      'TC_M4_009',
      'M4 Restore Clock',
      'Post-restore edits survive server restart via continuous Yjs clocks + pendingStructs fallback',
      'fromSnapshot=true, postRestore=kept, gapFallback=ok',
    );
  });
});
