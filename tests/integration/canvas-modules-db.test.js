/**
 * Real-MySQL Integration Suite: Frontend Canvas Geometry, Hit-Testing & Layer Stack (TC_CANVAS_001–005).
 * Seeds real `board_objects` rows in MySQL, loads them into the browser `node:vm` canvas scripts,
 * executes geometry/hit-testing/layer-stack/occlusion logic, and persists updates back to MySQL.
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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
  seedBoardObject,
} from '../setup/test-db.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let getBoardObjects;
let batchMutateBoardObjects;
const runPrefix = makeTestRunPrefix('canvasdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ getBoardObjects, batchMutateBoardObjects } = await import('../../src/modules/objects/object.service.js'));
  }
});

after(async () => {
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
  if (appPool) await appPool.end().catch(() => {});
});

function loadCanvasVm(overrides = {}) {
  const ctx = vm.createContext({
    console, Math, Number, String, Boolean, Array, Object, Set, Map,
    MIN_ZOOM: 0.25, MAX_ZOOM: 4,
    FONT_STACKS: { sans: 'Inter, sans-serif', mono: 'monospace' },
    STROKE_COLORS: { '#FEF08A': '#CA8A04' },
    zoom: 1, panX: 0, panY: 0, canEdit: true, objects: [],
    selectedIds: new Set(), hiddenBadgeHits: [],
    viewportEl: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 1200, height: 800 }) },
    stackPopover: null, stackPopoverState: null, hoveredLayerId: null,
    updateSelectionUI: () => {}, scheduleRender: () => {}, showToast: () => {},
    batchApi: async () => ({}), history: { push: () => {} },
    ...overrides,
  });
  for (const rel of ['public/js/board/geometry.js', 'public/js/board/hit-testing.js', 'public/js/board/layers-stack.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8'), ctx, { filename: rel });
  }
  return ctx;
}

async function withBoard(fn) {
  const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
  const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
  try {
    await fn({ owner, boardId, wsId });
  } finally {
    await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
  }
}

describe('Frontend Canvas Modules — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_CANVAS_001 | geometry.js transforms and computes bounds on real MySQL-loaded rotated object', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'cv1_r', type: 'rect', x: 100, y: 100, w: 200, h: 100, rotation: 90 });
      const [rect] = await getBoardObjects(boardId);
      const ctx = loadCanvasVm({ zoom: 2, panX: 50, panY: -30, objects: [rect] });

      assert.equal(ctx.clampZoom(0.01), 0.25);
      assert.equal(ctx.clampZoom(99), 4);
      const world = ctx.screenToWorld(260, 190);
      assert.deepEqual({ x: world.x, y: world.y }, { x: 100, y: 100 });
      const lp = ctx.worldToLocal(200, 50, rect);
      const wp = ctx.localToWorld(lp.x, lp.y, rect);
      assert.ok(Math.abs(wp.x - 200) < 0.001 && Math.abs(wp.y - 50) < 0.001);
      const bounds = ctx.getBounds(rect);
      assert.ok(Math.abs((bounds.maxX - bounds.minX) - 100) < 0.001);
      assert.equal(ctx.normalizeHex('#abc'), '#AABBCC');
    });
  });

  test('TC_CANVAS_002 | hit-testing.js detects handles on real MySQL objects and blocks read-only viewers', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'cv2_s', type: 'sticky', x: 100, y: 100, w: 200, h: 160 });
      await seedBoardObject(db.pool, boardId, { id: 'cv2_c', type: 'connector', x: 50, y: 50, w: 150, h: 100 });
      const objs = await getBoardObjects(boardId);
      const ctx = loadCanvasVm({ objects: objs, selectedIds: new Set(['cv2_s']), canEdit: true });
      assert.equal(ctx.hitHandle(300, 260)?.mode, 'resize');
      assert.equal(ctx.hitHandle(200, 72)?.mode, 'rotate');
      ctx.selectedIds = new Set(['cv2_c']);
      assert.equal(ctx.hitHandle(50, 50)?.mode, 'conn-start');
      assert.equal(ctx.hitHandle(200, 150)?.mode, 'conn-end');
      ctx.canEdit = false;
      assert.equal(ctx.hitHandle(200, 150), null);
    });
  });

  test('TC_CANVAS_003 | hit-testing.js orders hits connector -> shape -> frame on real MySQL objects', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'cv3_f', type: 'frame', x: 0, y: 0, w: 400, h: 300, text: 'Sprint' });
      await seedBoardObject(db.pool, boardId, { id: 'cv3_e', type: 'ellipse', x: 50, y: 50, w: 200, h: 100 });
      await seedBoardObject(db.pool, boardId, { id: 'cv3_c', type: 'connector', x: 50, y: 100, w: 200, h: 0 });
      const ctx = loadCanvasVm({ objects: await getBoardObjects(boardId) });
      assert.deepEqual(Array.from(ctx.hitObjectsAt(150, 100), (h) => h.id), ['cv3_c', 'cv3_e', 'cv3_f']);
      assert.equal(ctx.hitObject(52, 52)?.id, 'cv3_f');
      assert.equal(ctx.hitObject(30, -14)?.id, 'cv3_f');
    });
  });

  test('TC_CANVAS_004 | layers-stack.js computes tier-isolated zIndex updates and persists them to real MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'cv4_f', type: 'frame', zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'cv4_s1', type: 'sticky', zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'cv4_s2', type: 'rect', zIndex: 1 });
      await seedBoardObject(db.pool, boardId, { id: 'cv4_s3', type: 'ellipse', zIndex: 2 });
      const ctx = loadCanvasVm({ objects: await getBoardObjects(boardId), selectedIds: new Set(['cv4_s1']) });
      const updates = JSON.parse(JSON.stringify(Array.from(ctx.computeLayerUpdates('front'), (u) => ({ id: u.id, zIndex: u.zIndex }))));
      await batchMutateBoardObjects(boardId, owner.id, { updates });
      const [rows] = await db.pool.execute(
        "SELECT id, z_index FROM board_objects WHERE board_id = ? AND type != 'frame' ORDER BY z_index",
        [boardId],
      );
      assert.deepEqual(rows.map((r) => [r.id, r.z_index]), [['cv4_s2', 0], ['cv4_s3', 1], ['cv4_s1', 2]]);
    });
  });

  test('TC_CANVAS_005 | layers-stack.js detects occluded real MySQL shapes and ignores transparent text/frames', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'cv5_hidden', type: 'sticky', x: 110, y: 110, w: 60, h: 60, zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'cv5_txt', type: 'text', x: 90, y: 90, w: 200, h: 200, bgColor: '', zIndex: 2 });
      await seedBoardObject(db.pool, boardId, { id: 'cv5_cover', type: 'rect', x: 100, y: 100, w: 120, h: 120, zIndex: 1 });
      await seedBoardObject(db.pool, boardId, { id: 'cv5_frame', type: 'frame', x: 0, y: 0, w: 500, h: 500, zIndex: 0 });

      const ctx = loadCanvasVm({ objects: await getBoardObjects(boardId) });
      const groups = ctx.getHiddenObjectGroupsLocal();
      assert.equal(groups.length, 1);
      assert.equal(groups[0].covererId, 'cv5_cover');
      assert.deepEqual([...groups[0].hiddenIds], ['cv5_hidden']);
    });
  });
});
