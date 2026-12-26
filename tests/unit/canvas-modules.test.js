// Unit tests for M2 frontend canvas modules inside node:vm:
// public/js/board/geometry.js, hit-testing.js, and layers-stack.js.
// Run via: npm test  or  node --test tests/unit/canvas-modules.test.js
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT_DIR, reportCase } from '../setup/test-setup.js';

function loadCanvasVm(overrides = {}) {
  const ctx = vm.createContext({
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    MIN_ZOOM: 0.25,
    MAX_ZOOM: 4,
    FONT_STACKS: { sans: 'Inter, sans-serif', mono: 'monospace' },
    STROKE_COLORS: { '#FEF08A': '#CA8A04' },
    zoom: 1,
    panX: 0,
    panY: 0,
    canEdit: true,
    objects: [],
    selectedIds: new Set(),
    hiddenBadgeHits: [],
    viewportEl: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 1200, height: 800 }) },
    stackPopover: null,
    stackPopoverState: null,
    hoveredLayerId: null,
    updateSelectionUI: () => {},
    scheduleRender: () => {},
    showToast: () => {},
    batchApi: async () => ({}),
    history: { push: () => {} },
    ...overrides,
  });

  for (const rel of [
    'public/js/board/geometry.js',
    'public/js/board/hit-testing.js',
    'public/js/board/layers-stack.js',
  ]) {
    const abs = path.join(ROOT_DIR, rel);
    vm.runInContext(fs.readFileSync(abs, 'utf8'), ctx, { filename: rel });
  }
  return ctx;
}

describe('Frontend Canvas Geometry, Hit-Testing & Layer Stack Checks (M2)', () => {
  test('TC_CANVAS_001 | geometry.js clamps zoom, round-trips screen/world & rotated local coords, and computes rotated bounds', () => {
    const ctx = loadCanvasVm({ zoom: 2, panX: 50, panY: -30 });

    assert.equal(ctx.clampZoom(0.01), 0.25);
    assert.equal(ctx.clampZoom(99), 4);
    assert.equal(ctx.clampZoom(1.5), 1.5);

    const world = ctx.screenToWorld(260, 190); // sx-10-50=200 /2 = 100, sy-20+30=200 /2 = 100
    assert.deepEqual({ x: world.x, y: world.y }, { x: 100, y: 100 });
    const backScreen = ctx.worldToScreen(world.x, world.y);
    assert.deepEqual({ x: backScreen.x, y: backScreen.y }, { x: 250, y: 170 });

    const rect = { type: 'rect', x: 100, y: 100, w: 200, h: 100, rotation: 90 };
    const lp = ctx.worldToLocal(200, 50, rect);
    const wp = ctx.localToWorld(lp.x, lp.y, rect);
    assert.ok(Math.abs(wp.x - 200) < 0.001 && Math.abs(wp.y - 50) < 0.001);

    const bounds = ctx.getBounds(rect);
    assert.ok(Math.abs((bounds.maxX - bounds.minX) - 100) < 0.001);
    assert.ok(Math.abs((bounds.maxY - bounds.minY) - 200) < 0.001);

    assert.equal(ctx.normalizeHex('#abc'), '#AABBCC');
    assert.equal(ctx.normalizeHex('not-a-color', '#FFFFFF'), '#FFFFFF');
    assert.equal(ctx.isDarkColor('#0F172A'), true);
    assert.equal(ctx.isDarkColor('#FEF08A'), false);
    assert.deepEqual({ ...ctx.normalizeSize('connector', 0, 0) }, { w: 180, h: 0 });
    assert.deepEqual({ ...ctx.normalizeSize('rect', 10, 10) }, { w: 60, h: 40 });

    reportCase('TC_CANVAS_001', 'geometry.js', 'Zoom clamp, pan/zoom transforms, rotated bounds & color/size normalization', 'allTransformsAccurate=true');
  });

  test('TC_CANVAS_002 | hit-testing.js detects resize, rotate & connector endpoint handles and blocks read-only viewers', () => {
    const sticky = { id: 's1', type: 'sticky', x: 100, y: 100, w: 200, h: 160, rotation: 0 };
    const conn = { id: 'c1', type: 'connector', x: 50, y: 50, w: 150, h: 100, rotation: 0 };

    const ctx = loadCanvasVm({ objects: [sticky, conn], selectedIds: new Set(['s1']), canEdit: true });
    assert.equal(ctx.hitHandle(300, 260)?.mode, 'resize');
    assert.equal(ctx.hitHandle(200, 72)?.mode, 'rotate');
    assert.equal(ctx.hitHandle(200, 180), null);

    ctx.selectedIds = new Set(['c1']);
    assert.equal(ctx.hitHandle(50, 50)?.mode, 'conn-start');
    assert.equal(ctx.hitHandle(200, 150)?.mode, 'conn-end');

    // Viewers cannot grab edit handles
    ctx.canEdit = false;
    assert.equal(ctx.hitHandle(200, 150), null);

    reportCase('TC_CANVAS_002', 'hit-testing.js', 'Detect resize/rotate/connector handles & block viewers', 'viewerBlocked=true');
  });

  test('TC_CANVAS_003 | hit-testing.js orders hits connector -> shape -> frame and respects ellipse/frame-title geometry', () => {
    const frame = { id: 'f1', type: 'frame', x: 0, y: 0, w: 400, h: 300, text: 'Sprint Board', rotation: 0 };
    const ellipse = { id: 'e1', type: 'ellipse', x: 50, y: 50, w: 200, h: 100, rotation: 0 };
    const conn = { id: 'c1', type: 'connector', x: 50, y: 100, w: 200, h: 0, rotation: 0 };

    const ctx = loadCanvasVm({ objects: [frame, ellipse, conn] });

    // Center overlaps connector, ellipse, and frame -> connector wins first
    const hits = ctx.hitObjectsAt(150, 100);
    assert.deepEqual(Array.from(hits, (h) => h.id), ['c1', 'e1', 'f1']);

    // Top-left corner of ellipse bounding box misses ellipse, hits frame underneath
    assert.equal(ctx.hitObject(52, 52)?.id, 'f1');

    // Frame title bar above top edge still selects the frame
    assert.equal(ctx.hitObject(30, -14)?.id, 'f1');

    reportCase('TC_CANVAS_003', 'hit-testing.js', 'Layer-priority hit order, ellipse miss at corner & frame title hit', 'order=c1>e1>f1');
  });

  test('TC_CANVAS_004 | layers-stack.js computes front/forward/backward/back zIndex updates per tier without mixing tiers', () => {
    const ctx = loadCanvasVm({
      objects: [
        { id: 'f1', type: 'frame', zIndex: 0 },
        { id: 's1', type: 'sticky', zIndex: 0 },
        { id: 's2', type: 'rect', zIndex: 1 },
        { id: 's3', type: 'ellipse', zIndex: 2 },
        { id: 'c1', type: 'connector', zIndex: 0 },
      ],
      selectedIds: new Set(['s1']),
    });

    const plain = (arr) => JSON.parse(JSON.stringify(Array.from(arr, (u) => ({ id: u.id, zIndex: u.zIndex }))));

    const toFront = ctx.computeLayerUpdates('front');
    assert.deepEqual(plain(toFront), [
      { id: 's2', zIndex: 0 },
      { id: 's3', zIndex: 1 },
      { id: 's1', zIndex: 2 },
    ]);

    const forwardOne = ctx.computeLayerUpdates('forward');
    assert.deepEqual(plain(forwardOne), [
      { id: 's2', zIndex: 0 },
      { id: 's1', zIndex: 1 },
    ]);

    ctx.selectedIds = new Set(['s3']);
    const toBack = ctx.computeLayerUpdates('back');
    assert.deepEqual(plain(toBack), [
      { id: 's3', zIndex: 0 },
      { id: 's1', zIndex: 1 },
      { id: 's2', zIndex: 2 },
    ]);

    ctx.selectedIds = new Set(['s2']);
    const backwardOne = ctx.computeLayerUpdates('backward');
    assert.deepEqual(plain(backwardOne), [
      { id: 's2', zIndex: 0 },
      { id: 's1', zIndex: 1 },
    ]);

    reportCase('TC_CANVAS_004', 'layers-stack.js', 'Tier-isolated front/forward/backward/back zIndex calculation', 'allActionsAccurate=true');
  });

  test('TC_CANVAS_005 | layers-stack.js detects objects fully hidden under opaque shapes and ignores transparent text/frames', () => {
    const ctx = loadCanvasVm({
      objects: [
        { id: 'hidden_note', type: 'sticky', x: 110, y: 110, w: 60, h: 60, zIndex: 0 },
        { id: 'transparent_text', type: 'text', x: 90, y: 90, w: 200, h: 200, bgColor: '', zIndex: 2 },
        { id: 'opaque_cover', type: 'rect', x: 100, y: 100, w: 120, h: 120, zIndex: 1 },
        { id: 'frame_bg', type: 'frame', x: 0, y: 0, w: 500, h: 500, zIndex: 0 },
      ],
    });

    const groups = ctx.getHiddenObjectGroupsLocal();
    const hiddenIds = ctx.getHiddenObjectIdsLocal();

    assert.equal(groups.length, 1);
    assert.equal(groups[0].covererId, 'opaque_cover');
    assert.deepEqual([...groups[0].hiddenIds], ['hidden_note']);
    assert.equal(hiddenIds.has('hidden_note'), true);
    assert.equal(hiddenIds.has('transparent_text'), false);
    assert.equal(hiddenIds.has('frame_bg'), false);

    reportCase('TC_CANVAS_005', 'layers-stack.js', 'Detect occluded shape under opaque coverer & ignore transparent text/frame', 'coverer=opaque_cover, hidden=hidden_note');
  });
});
