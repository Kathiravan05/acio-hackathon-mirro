// Unit tests for core whiteboard business logic in src/utils/:
// IDs, titles, snippets, bounding boxes, layer ordering, mirror (incl. frames/connectors), and hidden-object detection.
// Run via: npm run test:qa
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { makeId } from '../../src/utils/crypto.js';
import { formatUntitledBoardName, shortSnippet } from '../../src/utils/format.js';
import {
  getObjectBounds,
  getLayerTier,
  computeLayerOrder,
  getObjectsInFrontToBackOrder,
  findHiddenObjectGroups,
  findHiddenObjectIds,
  computeMirrorUpdates,
} from '../../src/utils/board-geometry.js';
import { reportCase } from '../setup/test-setup.js';

describe('Whiteboard Behavior, Layers & Mirroring Checks', () => {
  test('TC_BL_001 | New boards and items always generate unique IDs', () => {
    const a = makeId('b');
    const b = makeId('b');
    assert.match(a, /^b_[a-f0-9]{12}$/);
    assert.notEqual(a, b);
    reportCase('TC_BL_001', 'Business Logic', 'Prefixed unique ID generation', `id1=${a}, id2=${b}`);
  });

  test('TC_BL_002 | Blank boards get a readable "Untitled - date/time" name by default', () => {
    const title = formatUntitledBoardName(new Date('2026-12-22T06:39:00'));
    assert.match(title, /^Untitled - Dec 22, 2026 /);
    reportCase('TC_BL_002', 'Business Logic', 'Default blank board title formatting', `"${title}"`);
  });

  test('TC_BL_003 | Long note text is shortened cleanly for activity history logs', () => {
    const out = {
      collapsed: shortSnippet('  hello\n   world  '),
      empty: shortSnippet(''),
      truncated: shortSnippet('a'.repeat(50), 10),
      exact: shortSnippet('short', 10),
    };
    assert.deepEqual(out, { collapsed: 'hello world', empty: '', truncated: 'aaaaaaaaaa…', exact: 'short' });
    reportCase('TC_BL_003', 'Business Logic', 'Activity log snippet formatting', JSON.stringify(out));
  });

  test('TC_BL_004 | Bounding boxes calculate accurately for boxes, arrows, and rotated shapes', () => {
    const rect = getObjectBounds({ x: 100, y: 50, w: 200, h: 120 });
    const conn = getObjectBounds({ x: 400, y: 200, w: -180, h: -60 });
    const rot90 = getObjectBounds({ type: 'rect', x: 100, y: 100, w: 200, h: 100, rotation: 90 });
    const connRot = getObjectBounds({ type: 'connector', x: 0, y: 0, w: 100, h: 50, rotation: 90 });
    assert.deepEqual(rect, { minX: 100, minY: 50, maxX: 300, maxY: 170 });
    assert.deepEqual(conn, { minX: 220, minY: 140, maxX: 400, maxY: 200 });
    assert.deepEqual(rot90, { minX: 150, minY: 50, maxX: 250, maxY: 250 });
    assert.deepEqual(connRot, { minX: 0, minY: 0, maxX: 100, maxY: 50 });
    reportCase('TC_BL_004', 'Bounds', 'Axis-aligned bounds for shapes, reverse & rotated connectors', `rot90=${JSON.stringify(rot90)}, conn=${JSON.stringify(conn)}`);
  });

  test('TC_BL_005 | Frames stay in the background while shapes sit in the middle and arrows stay on top', () => {
    assert.equal(getLayerTier({ type: 'frame' }), 'frame');
    assert.equal(getLayerTier({ type: 'connector' }), 'connector');
    assert.equal(getLayerTier({ type: 'rect' }), 'shape');
    assert.equal(getLayerTier({ type: 'sticky' }), 'shape');
    assert.equal(getLayerTier({ type: 'text' }), 'shape');
    reportCase('TC_BL_005', 'Layers', 'Tier classification across frame/shape/connector', 'frame, connector, shape');
  });

  test('TC_BL_006 | Layer reordering safely does nothing when nothing is selected or command is invalid', () => {
    const objs = [{ id: 'a', type: 'rect', zIndex: 0 }, { id: 'b', type: 'rect', zIndex: 1 }];
    assert.deepEqual(computeLayerOrder(objs, [], 'front'), []);
    assert.deepEqual(computeLayerOrder(objs, ['a'], 'diagonal'), []);
    assert.deepEqual(computeLayerOrder(objs, null, 'front'), []);
    reportCase('TC_BL_006', 'Layers', 'computeLayerOrder rejects empty selection & unknown action', 'all returned []');
  });

  test('TC_BL_007 | Bring to Front, Forward, Backward, and Send to Back reorder single and multi-selected items', () => {
    const legacy = [
      { id: 'small', type: 'rect', zIndex: 0 },
      { id: 'mid', type: 'ellipse', zIndex: 0 },
      { id: 'big', type: 'rect', zIndex: 0 },
      { id: 'fr1', type: 'frame', zIndex: 0 },
    ];
    const fwd = computeLayerOrder(legacy, ['small'], 'forward');
    assert.deepEqual(fwd, [{ id: 'small', zIndex: 1 }, { id: 'big', zIndex: 2 }]);

    const ordered = [
      { id: 'mid', type: 'ellipse', zIndex: 0 },
      { id: 'small', type: 'rect', zIndex: 1 },
      { id: 'big', type: 'rect', zIndex: 2 },
    ];
    assert.deepEqual(computeLayerOrder(ordered, ['small'], 'front'), [{ id: 'big', zIndex: 1 }, { id: 'small', zIndex: 2 }]);
    assert.deepEqual(computeLayerOrder(ordered, ['big'], 'front'), []);
    assert.deepEqual(computeLayerOrder(ordered, ['big'], 'forward'), []);
    assert.deepEqual(computeLayerOrder(ordered, ['big'], 'backward'), [{ id: 'big', zIndex: 1 }, { id: 'small', zIndex: 2 }]);
    assert.deepEqual(computeLayerOrder(ordered, ['big'], 'back'), [{ id: 'big', zIndex: 0 }, { id: 'mid', zIndex: 1 }, { id: 'small', zIndex: 2 }]);
    assert.deepEqual(computeLayerOrder(ordered, ['mid'], 'back'), []);
    assert.deepEqual(computeLayerOrder(ordered, ['mid'], 'backward'), []);
    assert.deepEqual(computeLayerOrder(ordered, ['mid', 'small'], 'front'), [{ id: 'big', zIndex: 0 }, { id: 'mid', zIndex: 1 }, { id: 'small', zIndex: 2 }]);
    reportCase('TC_BL_007', 'Layers', 'All 4 layer actions, boundary no-ops, and multi-select relative order', `forward=${JSON.stringify(fwd)}`);
  });

  test('TC_BL_008 | Flipping a connector arrow reverses its direction horizontally or vertically', () => {
    const objs = [{ id: 'c1', type: 'connector', x: 100, y: 120, w: 200, h: 40 }];
    const mx = computeMirrorUpdates(objs, ['c1'], 'x');
    const my = computeMirrorUpdates(objs, ['c1'], 'y');
    assert.deepEqual(mx, [{ id: 'c1', x: 300, w: -200 }]);
    assert.deepEqual(my, [{ id: 'c1', y: 160, h: -40 }]);
    reportCase('TC_BL_008', 'Mirror', 'Standalone connector reverse arrow on X and Y axis', `mx=${JSON.stringify(mx)}, my=${JSON.stringify(my)}`);
  });

  test('TC_BL_009 | Flipping a frame mirrors the frame and all shapes/arrows inside it together', () => {
    const board = [
      { id: 'f1', type: 'frame', x: 100, y: 100, w: 400, h: 300, flipX: false, flipY: false, rotation: 0 },
      { id: 'a', type: 'rect', x: 120, y: 150, w: 80, h: 60, flipX: false, flipY: false, rotation: 0 },
      { id: 'b', type: 'sticky', x: 380, y: 200, w: 100, h: 100, flipX: false, flipY: false, rotation: 30 },
      { id: 'c', type: 'connector', x: 200, y: 180, w: 180, h: 40 },
      { id: 'out', type: 'rect', x: 700, y: 150, w: 100, h: 60, flipX: false, flipY: false, rotation: 0 },
    ];
    const fx = computeMirrorUpdates(board, ['f1'], 'x');
    assert.deepEqual(fx, [
      { id: 'f1', flipX: true },
      { id: 'a', x: 400, flipX: true },
      { id: 'b', x: 120, flipX: true, rotation: 330 },
      { id: 'c', x: 400, w: -180 },
    ]);

    const afterX = board.map((o) => {
      const p = fx.find((u) => u.id === o.id);
      return p ? { ...o, ...p } : o;
    });
    const fx2 = computeMirrorUpdates(afterX, ['f1'], 'x');
    assert.deepEqual(fx2, [
      { id: 'f1', flipX: false },
      { id: 'a', x: 120, flipX: false },
      { id: 'b', x: 380, flipX: false, rotation: 30 },
      { id: 'c', x: 200, w: 180 },
    ]);

    const fy = computeMirrorUpdates(board, ['f1'], 'y');
    assert.deepEqual(fy, [
      { id: 'f1', flipY: true },
      { id: 'a', y: 290, flipY: true },
      { id: 'b', y: 200, flipY: true, rotation: 330 },
      { id: 'c', y: 320, h: -40 },
    ]);

    const both = computeMirrorUpdates(board, ['f1', 'a'], 'x');
    assert.equal(both.filter((u) => u.id === 'a').length, 1);
    reportCase('TC_BL_009', 'Mirror', 'Frame + contents mirror X/Y, double-mirror round-trip, no double-flip', `fxCount=${fx.length}, roundTripExact=true`);
  });

  test('TC_BL_010 | Flipping works on rotated frames and ignores invalid directions', () => {
    const board = [
      { id: 'rf', type: 'frame', x: 100, y: 100, w: 300, h: 200, flipX: false, flipY: false, rotation: 45 },
      { id: 'inside', type: 'text', x: 220, y: 180, w: 60, h: 40, flipX: false, flipY: false, rotation: 0 },
    ];
    assert.deepEqual(computeMirrorUpdates(board, ['rf'], 'z'), []);
    assert.deepEqual(computeMirrorUpdates(board, ['missing'], 'x'), []);
    const res = computeMirrorUpdates(board, ['rf'], 'x');
    assert.equal(res.length, 2);
    assert.equal(res[0].rotation, 315);
    assert.equal(res[1].id, 'inside');
    reportCase('TC_BL_010', 'Mirror', 'Rotated frame child containment & invalid axis guard', JSON.stringify(res));
  });

  test('TC_BL_011 | Layer stack list displays items in exact front-to-back visual order', () => {
    const objs = [
      { id: 'small', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 0 },
      { id: 'big', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 },
      { id: 'txt', type: 'text', x: 110, y: 110, w: 180, h: 40, bgColor: '', zIndex: 2 },
      { id: 'fr', type: 'frame', x: 50, y: 50, w: 400, h: 400, zIndex: 10 },
      { id: 'arrow', type: 'connector', x: 100, y: 100, w: 100, h: 50, zIndex: 0 },
    ];
    const order = getObjectsInFrontToBackOrder(objs).map((o) => o.id);
    assert.deepEqual(order, ['arrow', 'txt', 'big', 'small', 'fr']);
    reportCase('TC_BL_011', 'Layers', 'Top-down visual order: connectors -> shapes -> frames', order.join(' > '));
  });

  test('TC_BL_012 | Hidden-object detector spots shapes completely covered by larger items', () => {
    const objs = [
      { id: 'tiny', type: 'ellipse', x: 130, y: 130, w: 30, h: 30, zIndex: -1 },
      { id: 'small', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 0 },
      { id: 'big', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 },
      { id: 'txtClear', type: 'text', x: 110, y: 110, w: 180, h: 40, bgColor: '', zIndex: 2 },
      { id: 'txtBg', type: 'text', x: 115, y: 115, w: 80, h: 80, bgColor: '#FEF08A', zIndex: 3 },
    ];
    const groups = findHiddenObjectGroups(objs);
    const ids = findHiddenObjectIds(objs);
    assert.deepEqual(groups, [
      { covererId: 'txtBg', hiddenIds: ['small', 'tiny'] },
    ]);
    assert.equal(ids.has('tiny'), true);
    assert.equal(ids.has('small'), true);
    assert.equal(ids.has('big'), false);
    assert.equal(ids.has('txtClear'), false);
    reportCase('TC_BL_012', 'Hidden Objects', 'Group buried shapes under front-most opaque coverer (incl. text bgColor)', JSON.stringify(groups));
  });

  test('TC_BL_013 | Bringing a hidden item forward removes its hidden warning immediately', () => {
    const objs = [
      { id: 'small', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 5 },
      { id: 'big', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 },
    ];
    assert.equal(findHiddenObjectIds(objs).size, 0);
    assert.deepEqual(findHiddenObjectGroups(objs), []);
    reportCase('TC_BL_013', 'Hidden Objects', 'Rescued object clears hidden badge', 'hiddenCount=0');
  });

  test('TC_BL_014 | Geometry and mirror helpers guard null inputs, nested frames, and vertical connector children', () => {
    assert.deepEqual(getObjectBounds(null), { minX: 0, minY: 0, maxX: 0, maxY: 0 });
    assert.equal(getLayerTier(null), 'shape');
    assert.deepEqual(computeLayerOrder(null, null, 'front'), []);
    assert.deepEqual(getObjectsInFrontToBackOrder(null), []);
    assert.deepEqual(computeMirrorUpdates(null, null, 'x'), []);
    assert.deepEqual(computeMirrorUpdates([{ id: 'r1', type: 'rect' }], ['missing'], 'x'), []);

    const nestedBoard = [
      { id: 'outer', type: 'frame', x: 0, y: 0, w: 400, h: 400, rotation: 0 },
      { id: 'inner', type: 'frame', x: 20, y: 20, w: 100, h: 100, rotation: 0 },
      { id: 'childConn', type: 'connector', x: 50, y: 60, w: 80, h: 40 },
      { id: 'outside', type: 'sticky', x: 900, y: 900, w: 100, h: 100, rotation: 0 },
    ];
    const patches = computeMirrorUpdates(nestedBoard, ['outer', 'inner', 'outside'], 'y');
    const byId = Object.fromEntries(patches.map((p) => [p.id, p]));
    assert.equal(byId.outer.flipY, true);
    assert.equal(byId.inner.flipY, true);
    assert.equal(byId.childConn.h, -40);
    assert.equal(byId.outside.flipY, true);
    reportCase('TC_BL_014', 'Geometry + Mirror', 'Null guards, nested frame skip & child connector Y-mirror', `patches=${patches.length}`);
  });
});
