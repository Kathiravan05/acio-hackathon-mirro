// Zero-dependency unit tests using Node's built-in test runner.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_TYPES,
  ALLOWED_FONTS,
  ALLOWED_SHARE_ROLES,
  DEFAULT_OBJECT_STYLE,
} from '../src/constants/board.constants.js';
import {
  hasBoardRole,
  makeId,
  makeToken,
  hashToken,
  hashPassword,
  verifyPassword,
  parseBearer,
} from '../src/utils/crypto.js';
import {
  parseJsonArray,
  clampCoord,
  clampObjectSize,
  normalizeRotation,
  normalizeFontFamily,
  normalizeTextAlign,
  normalizeTextVAlign,
  clampFontSize,
  stepFontSize,
  toBool,
  normalizeZIndex,
  normalizeColor,
  normalizeOptionalColor,
} from '../src/utils/validation.js';
import {
  getLayerTier,
  computeLayerOrder,
  getObjectsInFrontToBackOrder,
  findHiddenObjectGroups,
  findHiddenObjectIds,
  computeMirrorUpdates,
  getObjectBounds,
} from '../src/utils/board-geometry.js';
import {
  formatUntitledBoardName,
  shortSnippet,
} from '../src/utils/format.js';

function showCase(num, testing, returned) {
  if (process.env.MIRRO_VERBOSE !== '1') return;
  console.log(`\n  [Unit ${String(num).padStart(2, '0')}/21] Testing : ${testing}`);
  console.log(`                 Returned: ${returned}`);
}

test('01. Board roles follow owner > editor > commenter > viewer permissions', () => {
  const checks = [
    ['owner->owner', hasBoardRole('owner', 'owner'), true],
    ['owner->editor', hasBoardRole('owner', 'editor'), true],
    ['owner->commenter', hasBoardRole('owner', 'commenter'), true],
    ['owner->viewer', hasBoardRole('owner', 'viewer'), true],
    ['editor->owner', hasBoardRole('editor', 'owner'), false],
    ['editor->editor', hasBoardRole('editor', 'editor'), true],
    ['editor->viewer', hasBoardRole('editor', 'viewer'), true],
    ['commenter->editor', hasBoardRole('commenter', 'editor'), false],
    ['commenter->commenter', hasBoardRole('commenter', 'commenter'), true],
    ['commenter->viewer', hasBoardRole('commenter', 'viewer'), true],
    ['viewer->commenter', hasBoardRole('viewer', 'commenter'), false],
    ['viewer->viewer', hasBoardRole('viewer', 'viewer'), true],
    ['unknown->viewer', hasBoardRole('unknown', 'viewer'), false],
    ['undefined->viewer', hasBoardRole(undefined, 'viewer'), false],
  ];
  for (const [label, actual, expected] of checks) {
    assert.equal(actual, expected, label);
  }
  showCase(
    1,
    'Role hierarchy checks (14 pairs across owner/editor/commenter/viewer/invalid)',
    checks.map(([label, actual]) => `${label}=${actual}`).join(', '),
  );
});

test('02. Invite links can grant viewer/commenter/editor access, never board owner', () => {
  const result = {
    owner: ALLOWED_SHARE_ROLES.has('owner'),
    editor: ALLOWED_SHARE_ROLES.has('editor'),
    commenter: ALLOWED_SHARE_ROLES.has('commenter'),
    viewer: ALLOWED_SHARE_ROLES.has('viewer'),
  };
  assert.equal(result.owner, false);
  assert.equal(result.editor, true);
  assert.equal(result.commenter, true);
  assert.equal(result.viewer, true);
  showCase(
    2,
    'ALLOWED_SHARE_ROLES rejects owner and allows editor/commenter/viewer',
    JSON.stringify(result),
  );
});

test('03. Only the 7 supported whiteboard item types are allowed (unsafe types blocked)', () => {
  const required = ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame'];
  for (const type of required) {
    assert.equal(ALLOWED_TYPES.has(type), true);
  }
  const rejected = ALLOWED_TYPES.has('script');
  assert.equal(rejected, false);
  showCase(
    3,
    'All 7 M2 object types accepted; invalid type "script" rejected',
    `allowed=[${[...ALLOWED_TYPES].join(', ')}], script=${rejected}`,
  );
});

test('04. Only the 5 supported font styles are allowed', () => {
  const required = ['sans', 'serif', 'mono', 'rounded', 'hand'];
  for (const font of required) {
    assert.equal(ALLOWED_FONTS.has(font), true);
  }
  const rejected = ALLOWED_FONTS.has('papyrus');
  assert.equal(rejected, false);
  showCase(
    4,
    'All 5 font families accepted; unknown font "papyrus" rejected',
    `allowed=[${[...ALLOWED_FONTS].join(', ')}], papyrus=${rejected}`,
  );
});

test('05. Every new board and item gets its own unique ID', () => {
  const a = makeId('b');
  const b = makeId('b');
  assert.match(a, /^b_[a-f0-9]{12}$/);
  assert.notEqual(a, b);
  showCase(
    5,
    'makeId("b") generates unique b_<12 hex> IDs',
    `id1=${a}, id2=${b}, unique=${a !== b}`,
  );
});

test('06. Login session tokens are unique and securely hashed before saving', () => {
  const token = makeToken();
  const token2 = makeToken();
  assert.ok(token.length >= 40);
  assert.notEqual(token, token2);

  const h1 = hashToken(token);
  const h2 = hashToken(token);
  assert.match(h1, /^[a-f0-9]{64}$/);
  assert.equal(h1, h2);
  assert.notEqual(h1, token);
  showCase(
    6,
    'makeToken() length/uniqueness + hashToken() deterministic SHA-256 (64 hex chars)',
    `tokenLen=${token.length}, unique=${token !== token2}, hashLen=${h1.length}, sameHash=${h1 === h2}`,
  );
});

test('07. User passwords are encrypted safely and wrong passwords are rejected', async () => {
  const h1 = await hashPassword('secret-pass-123');
  const h2 = await hashPassword('secret-pass-123');
  assert.notEqual(h1, h2);
  assert.equal(h1.length, 161);

  const ok = await verifyPassword('secret-pass-123', h1);
  const wrong = await verifyPassword('wrong-password', h1);
  const malformed = await verifyPassword('secret-pass-123', 'malformed');
  const empty = await verifyPassword('secret-pass-123', '');
  assert.equal(ok, true);
  assert.equal(wrong, false);
  assert.equal(malformed, false);
  assert.equal(empty, false);
  showCase(
    7,
    'Salted scrypt hashes differ per call; verify valid/wrong/malformed/empty password',
    `hashLen=${h1.length}, uniqueSalt=${h1 !== h2}, valid=${ok}, wrong=${wrong}, malformed=${malformed}, empty=${empty}`,
  );
});

test('08. Login authorization header extracts the session token safely', () => {
  const out = {
    standard: parseBearer('Bearer abc123'),
    spacedLower: parseBearer('bearer   xyz.456  '),
    basic: parseBearer('Basic abc123'),
    emptyToken: parseBearer('Bearer '),
    empty: parseBearer(''),
    undef: parseBearer(undefined),
  };
  assert.equal(out.standard, 'abc123');
  assert.equal(out.spacedLower, 'xyz.456');
  assert.equal(out.basic, null);
  assert.equal(out.emptyToken, null);
  assert.equal(out.empty, null);
  assert.equal(out.undef, null);
  showCase(
    8,
    'Authorization Bearer header parsing (valid, mixed-case, Basic, empty, undefined)',
    JSON.stringify(out),
  );
});

test('09. Saved board templates load cleanly from both string and JSON formats', () => {
  const out = {
    array: parseJsonArray([{ id: 1 }]),
    jsonStr: parseJsonArray('[{"type":"sticky"}]'),
    objStr: parseJsonArray('{"not":"array"}'),
    badJson: parseJsonArray('invalid json'),
    nullVal: parseJsonArray(null),
  };
  assert.deepEqual(out.array, [{ id: 1 }]);
  assert.deepEqual(out.jsonStr, [{ type: 'sticky' }]);
  assert.deepEqual(out.objStr, []);
  assert.deepEqual(out.badJson, []);
  assert.deepEqual(out.nullVal, []);
  showCase(
    9,
    'parseJsonArray on array, JSON string, object string, invalid JSON, and null',
    JSON.stringify(out),
  );
});

test('10. Canvas positions support negative coordinates and stay within safe bounds', () => {
  const out = {
    neg: clampCoord(-450),
    round: clampCoord(123.7),
    maxClamp: clampCoord(999999),
    minClamp: clampCoord(-999999),
    fallback: clampCoord('not-a-number', 80),
  };
  assert.equal(out.neg, -450);
  assert.equal(out.round, 124);
  assert.equal(out.maxClamp, 100000);
  assert.equal(out.minClamp, -100000);
  assert.equal(out.fallback, 80);
  showCase(
    10,
    'clampCoord(-450, 123.7, 999999, -999999, invalid->80)',
    JSON.stringify(out),
  );
});

test('11. New blank boards receive a readable "Untitled - date/time" default title', () => {
  const name = formatUntitledBoardName(new Date('2026-12-22T06:39:00'));
  assert.match(name, /^Untitled - Dec 22, 2026 /);
  showCase(
    11,
    'formatUntitledBoardName(2026-12-22T06:39:00)',
    `"${name}"`,
  );
});

test('12. Long note text is trimmed cleanly for activity log previews', () => {
  const out = {
    collapsed: shortSnippet('  hello\n   world  '),
    empty: shortSnippet(''),
    truncated: shortSnippet('a'.repeat(50), 10),
    short: shortSnippet('short', 10),
  };
  assert.equal(out.collapsed, 'hello world');
  assert.equal(out.empty, '');
  assert.equal(out.truncated, 'aaaaaaaaaa…');
  assert.equal(out.short, 'short');
  showCase(
    12,
    'shortSnippet collapses newlines/spaces and truncates strings > maxLen',
    JSON.stringify(out),
  );
});

test('13. All 7 whiteboard shape types have complete default sizes and styles', () => {
  const types = ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame'];
  for (const type of types) {
    assert.ok(DEFAULT_OBJECT_STYLE[type], `Missing default style for ${type}`);
    assert.ok(typeof DEFAULT_OBJECT_STYLE[type].color === 'string');
    assert.ok(typeof DEFAULT_OBJECT_STYLE[type].textColor === 'string');
    assert.ok(typeof DEFAULT_OBJECT_STYLE[type].fontFamily === 'string');
    assert.equal(typeof DEFAULT_OBJECT_STYLE[type].isBold, 'boolean');
    assert.equal(typeof DEFAULT_OBJECT_STYLE[type].isItalic, 'boolean');
    assert.equal(typeof DEFAULT_OBJECT_STYLE[type].bgColor, 'string');
    assert.equal(typeof DEFAULT_OBJECT_STYLE[type].flipX, 'boolean');
    assert.equal(typeof DEFAULT_OBJECT_STYLE[type].flipY, 'boolean');
    assert.equal(typeof DEFAULT_OBJECT_STYLE[type].textAlign, 'string');
    assert.equal(typeof DEFAULT_OBJECT_STYLE[type].textVAlign, 'string');
    assert.equal(DEFAULT_OBJECT_STYLE[type].zIndex, 0);
    assert.equal(DEFAULT_OBJECT_STYLE[type].rotation, 0);
  }
  assert.equal(DEFAULT_OBJECT_STYLE.sticky.isBold, false);
  assert.equal(DEFAULT_OBJECT_STYLE.rect.isBold, true);
  assert.equal(DEFAULT_OBJECT_STYLE.halfcircle.isBold, true);
  assert.equal(DEFAULT_OBJECT_STYLE.text.isBold, true);
  showCase(
    13,
    'DEFAULT_OBJECT_STYLE has color, font, bold/italic, bgColor, flip, align, zIndex, rotation for all 7 types',
    `types=${types.length}, sticky.isBold=${DEFAULT_OBJECT_STYLE.sticky.isBold}, rect.isBold=${DEFAULT_OBJECT_STYLE.rect.isBold}, text.isBold=${DEFAULT_OBJECT_STYLE.text.isBold}, zIndex/rotation=0`,
  );
});

test('14. Shape sizes stay within safe limits while arrows can point in any direction', () => {
  const out = {
    stickyMin: clampObjectSize('sticky', 10, 10),
    halfMin: clampObjectSize('halfcircle', 10, 10),
    textMin: clampObjectSize('text', 20, 10),
    frameMin: clampObjectSize('frame', 50, 50),
    rectMax: clampObjectSize('rect', 99999, 99999),
    connNeg: clampObjectSize('connector', -240, -80),
    connZero: clampObjectSize('connector', 0, 0),
  };
  assert.deepEqual(out.stickyMin, { w: 60, h: 40 });
  assert.deepEqual(out.halfMin, { w: 60, h: 40 });
  assert.deepEqual(out.textMin, { w: 40, h: 28 });
  assert.deepEqual(out.frameMin, { w: 120, h: 80 });
  assert.deepEqual(out.rectMax, { w: 4000, h: 4000 });
  assert.deepEqual(out.connNeg, { w: -240, h: -80 });
  assert.deepEqual(out.connZero, { w: 180, h: 0 });
  showCase(
    14,
    'Min/max size clamping for shapes & signed/zero deltas for connectors',
    JSON.stringify(out),
  );
});

test('15. Rotation angles, font names, font sizes, and color codes reject invalid values', () => {
  const out = {
    rot: [
      normalizeRotation(0),
      normalizeRotation(360),
      normalizeRotation(-45),
      normalizeRotation(405.4),
      normalizeRotation('bad'),
    ],
    font: [normalizeFontFamily('SERIF'), normalizeFontFamily('mono'), normalizeFontFamily('unknown')],
    size: [clampFontSize(0), clampFontSize(-5), clampFontSize(6), clampFontSize(24.6), clampFontSize(200)],
    color: [
      normalizeColor('#ff00aa'),
      normalizeColor('#abc'),
      normalizeColor('javascript:alert(1)', '#0F172A'),
    ],
  };
  assert.deepEqual(out.rot, [0, 0, 315, 45, 0]);
  assert.deepEqual(out.font, ['serif', 'mono', 'sans']);
  assert.deepEqual(out.size, [0, 0, 10, 25, 96]);
  assert.deepEqual(out.color, ['#FF00AA', '#ABC', '#0F172A']);
  showCase(
    15,
    'Rotation wrapping, font fallback, fontSize clamping (10..96 or 0), hex color XSS sanitization',
    JSON.stringify(out),
  );
});

test('16. Bounding boxes calculate accurately for normal, rotated, and arrow items', () => {
  const standard = getObjectBounds({ x: 100, y: 50, w: 200, h: 120 });
  const connector = getObjectBounds({ x: 400, y: 200, w: -180, h: -60 });
  const rotated90 = getObjectBounds({ type: 'rect', x: 100, y: 100, w: 200, h: 100, rotation: 90 });
  assert.deepEqual(standard, { minX: 100, minY: 50, maxX: 300, maxY: 170 });
  assert.deepEqual(connector, { minX: 220, minY: 140, maxX: 400, maxY: 200 });
  assert.deepEqual(rotated90, { minX: 150, minY: 50, maxX: 250, maxY: 250 });
  showCase(
    16,
    'Bounding box math for normal rect, reverse connector, and 90°-rotated rect',
    `rect=${JSON.stringify(standard)}, connector=${JSON.stringify(connector)}, rotated90=${JSON.stringify(rotated90)}`,
  );
});

test('17. Font size +/- buttons, text highlights, and boolean flags update cleanly', () => {
  const sizes = {
    stickyPlus: stepFontSize(0, 'sticky', 2),
    stickyMinus: stepFontSize(0, 'sticky', -2),
    textPlus: stepFontSize(0, 'text', 2),
    framePlus: stepFontSize(0, 'frame', 2),
    minClamp: stepFontSize(10, 'sticky', -4),
    maxClamp: stepFontSize(94, 'text', 10),
  };
  assert.deepEqual(sizes, {
    stickyPlus: 16,
    stickyMinus: 12,
    textPlus: 20,
    framePlus: 15,
    minClamp: 10,
    maxClamp: 96,
  });

  const optColors = {
    empty: normalizeOptionalColor(''),
    none: normalizeOptionalColor('none'),
    transparent: normalizeOptionalColor('transparent'),
    xss: normalizeOptionalColor('javascript:alert(1)'),
    shortHex: normalizeOptionalColor('#abc'),
    fullHex: normalizeOptionalColor('#1e293b'),
  };
  assert.deepEqual(optColors, {
    empty: '',
    none: '',
    transparent: '',
    xss: '',
    shortHex: '#ABC',
    fullHex: '#1E293B',
  });

  const bools = {
    true: toBool(true),
    one: toBool(1),
    strOne: toBool('1'),
    strTrue: toBool('true'),
    false: toBool(false),
    zero: toBool(0),
    strZero: toBool('0'),
    null: toBool(null),
    undef: toBool(undefined),
  };
  assert.deepEqual(bools, {
    true: true,
    one: true,
    strOne: true,
    strTrue: true,
    false: false,
    zero: false,
    strZero: false,
    null: false,
    undef: false,
  });
  showCase(
    17,
    'stepFontSize (+/- from defaults), normalizeOptionalColor (clear/XSS/hex), and toBool (MySQL 0/1)',
    `sizes=${JSON.stringify(sizes)}, colors=${JSON.stringify(optColors)}, bools=${JSON.stringify(bools)}`,
  );
});

test('18. Layer order buttons move items forward, to front, backward, and to back', () => {
  const norm = [
    normalizeZIndex(5.7),
    normalizeZIndex('bad', 3),
    normalizeZIndex(99999999),
    normalizeZIndex(-99999999),
  ];
  assert.deepEqual(norm, [6, 3, 1000000, -1000000]);

  assert.equal(getLayerTier({ type: 'frame' }), 'frame');
  assert.equal(getLayerTier({ type: 'connector' }), 'connector');
  assert.equal(getLayerTier({ type: 'rect' }), 'shape');
  assert.equal(getLayerTier({ type: 'sticky' }), 'shape');

  const shapes = [
    { id: 'small', type: 'rect', zIndex: 0 },
    { id: 'mid', type: 'ellipse', zIndex: 0 },
    { id: 'big', type: 'rect', zIndex: 0 },
    { id: 'fr1', type: 'frame', zIndex: 0 },
  ];
  const fwd = computeLayerOrder(shapes, ['small'], 'forward');
  assert.deepEqual(fwd, [
    { id: 'small', zIndex: 1 },
    { id: 'big', zIndex: 2 },
  ]);

  const ordered = [
    { id: 'mid', type: 'ellipse', zIndex: 0 },
    { id: 'small', type: 'rect', zIndex: 1 },
    { id: 'big', type: 'rect', zIndex: 2 },
  ];
  const front = computeLayerOrder(ordered, ['small'], 'front');
  const frontNoop = computeLayerOrder(ordered, ['big'], 'front');
  const backOne = computeLayerOrder(ordered, ['big'], 'backward');
  const toBack = computeLayerOrder(ordered, ['big'], 'back');
  const backNoop = computeLayerOrder(ordered, ['mid'], 'back');
  const multiFront = computeLayerOrder(ordered, ['mid', 'small'], 'front');

  assert.deepEqual(front, [{ id: 'big', zIndex: 1 }, { id: 'small', zIndex: 2 }]);
  assert.deepEqual(frontNoop, []);
  assert.deepEqual(computeLayerOrder(ordered, ['big'], 'forward'), []);
  assert.deepEqual(backOne, [{ id: 'big', zIndex: 1 }, { id: 'small', zIndex: 2 }]);
  assert.deepEqual(toBack, [{ id: 'big', zIndex: 0 }, { id: 'mid', zIndex: 1 }, { id: 'small', zIndex: 2 }]);
  assert.deepEqual(backNoop, []);
  assert.deepEqual(computeLayerOrder(ordered, ['mid'], 'backward'), []);
  assert.deepEqual(multiFront, [{ id: 'big', zIndex: 0 }, { id: 'mid', zIndex: 1 }, { id: 'small', zIndex: 2 }]);

  showCase(
    18,
    'Layer order zIndex sanitize, tier grouping, front/forward/backward/back & multi-select',
    `norm=${JSON.stringify(norm)}, forward=${JSON.stringify(fwd)}, front=${JSON.stringify(front)}, back=${JSON.stringify(toBack)}, noopFront=${JSON.stringify(frontNoop)}, multiFront=${JSON.stringify(multiFront)}`,
  );
});

test('19. Flipping (mirroring) horizontally or vertically works for shapes, arrows, and frames with items inside', () => {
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
    const patch = fx.find((u) => u.id === o.id);
    return patch ? { ...o, ...patch } : o;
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
  assert.deepEqual(both.find((u) => u.id === 'a'), { id: 'a', x: 400, flipX: true });

  const standalone = computeMirrorUpdates(board, ['out'], 'x');
  assert.deepEqual(standalone, [{ id: 'out', flipX: true }]);

  showCase(
    19,
    'Mirror frame horizontally & vertically (children + connector + rotation) + lossless double-mirror + standalone',
    `flipX=${JSON.stringify(fx)}, roundTrip=${JSON.stringify(fx2)}, flipY=${JSON.stringify(fy)}, standalone=${JSON.stringify(standalone)}`,
  );
});

test('20. Hidden-layer detector finds items buried completely under larger shapes', () => {
  const objs = [
    { id: 'small', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 0 },
    { id: 'big', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 },
    { id: 'txtClear', type: 'text', x: 110, y: 110, w: 180, h: 40, bgColor: '', zIndex: 2 },
    { id: 'fr', type: 'frame', x: 50, y: 50, w: 400, h: 400, zIndex: 10 },
    { id: 'arrow', type: 'connector', x: 100, y: 100, w: 100, h: 50, zIndex: 0 },
  ];

  const order = getObjectsInFrontToBackOrder(objs).map((o) => o.id);
  assert.deepEqual(order, ['arrow', 'txtClear', 'big', 'small', 'fr']);

  const hidden = findHiddenObjectIds(objs);
  assert.equal(hidden.has('small'), true);
  assert.equal(hidden.has('big'), false);
  assert.equal(hidden.has('txtClear'), false);
  assert.equal(hidden.has('arrow'), false);

  const groups = findHiddenObjectGroups([
    ...objs,
    { id: 'tiny', type: 'ellipse', x: 130, y: 130, w: 30, h: 30, zIndex: -1 },
  ]);
  assert.deepEqual(groups, [{ covererId: 'big', hiddenIds: ['small', 'tiny'] }]);

  const unhidden = findHiddenObjectIds(objs.map((o) => (o.id === 'small' ? { ...o, zIndex: 5 } : o)));
  assert.equal(unhidden.has('small'), false);

  showCase(
    20,
    'Front-to-back order, hidden object detection, grouping by coverer, and clear after bring-to-front',
    `order=[${order.join(' > ')}], hidden=[${[...hidden].join(', ')}], groups=${JSON.stringify(groups)}, afterBringFront=[${[...unhidden].join(', ')}]`,
  );
});

test('21. Horizontal and vertical text alignment settings reject invalid values', () => {
  const horiz = {
    left: normalizeTextAlign('left'),
    center: normalizeTextAlign('CENTER'),
    right: normalizeTextAlign('Right'),
    empty: normalizeTextAlign(''),
    justify: normalizeTextAlign('justify'),
    fallback: normalizeTextAlign('invalid', 'center'),
  };
  const vert = {
    top: normalizeTextVAlign('top'),
    middle: normalizeTextVAlign('MIDDLE'),
    bottom: normalizeTextVAlign('Bottom'),
    empty: normalizeTextVAlign(''),
    baseline: normalizeTextVAlign('baseline'),
    fallback: normalizeTextVAlign('invalid', 'middle'),
  };
  assert.deepEqual(horiz, {
    left: 'left',
    center: 'center',
    right: 'right',
    empty: '',
    justify: '',
    fallback: 'center',
  });
  assert.deepEqual(vert, {
    top: 'top',
    middle: 'middle',
    bottom: 'bottom',
    empty: '',
    baseline: '',
    fallback: 'middle',
  });
  showCase(
    21,
    'Horizontal (left/center/right) & vertical (top/middle/bottom) alignment normalization + invalid fallback',
    `horizontal=${JSON.stringify(horiz)}, vertical=${JSON.stringify(vert)}`,
  );
});
