// Unit tests for input validation, sanitization, defaults, and type normalization in src/constants and src/utils/validation.js.
// Run via: npm run test:qa
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_TYPES,
  ALLOWED_FONTS,
  DEFAULT_OBJECT_STYLE,
} from '../../src/constants/board.constants.js';
import {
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
  parseJsonArray,
} from '../../src/utils/validation.js';
import { reportCase } from '../setup/test-setup.js';

describe('Input Safety & Shape Validation Checks', () => {
  test('TC_VAL_001 | Only the 7 supported whiteboard shapes are accepted and unsafe types are blocked', () => {
    const valid = ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame'];
    for (const type of valid) assert.equal(ALLOWED_TYPES.has(type), true);
    assert.equal(ALLOWED_TYPES.has('script'), false);
    assert.equal(ALLOWED_TYPES.has('__proto__'), false);
    assert.equal(ALLOWED_TYPES.has(''), false);
    reportCase('TC_VAL_001', 'Validation', 'Object type allowlist (7 valid + 3 invalid)', `valid=7/7, rejected=[script,__proto__,""]`);
  });

  test('TC_VAL_002 | Only the 5 supported fonts are accepted and unknown fonts fall back safely', () => {
    const valid = ['sans', 'serif', 'mono', 'rounded', 'hand'];
    for (const font of valid) assert.equal(ALLOWED_FONTS.has(font), true);
    const out = {
      upper: normalizeFontFamily('SERIF'),
      trimmed: normalizeFontFamily('  mono  '),
      unknown: normalizeFontFamily('comic-sans'),
      empty: normalizeFontFamily(''),
      nullVal: normalizeFontFamily(null),
    };
    assert.deepEqual(out, { upper: 'serif', trimmed: 'mono', unknown: 'sans', empty: 'sans', nullVal: 'sans' });
    reportCase('TC_VAL_002', 'Validation', 'Font family allowlist & fallback normalization', JSON.stringify(out));
  });

  test('TC_VAL_003 | Every whiteboard shape type has full default colors, sizes, and text styles', () => {
    const types = ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame'];
    for (const t of types) {
      const def = DEFAULT_OBJECT_STYLE[t];
      assert.ok(def, `Missing defaults for ${t}`);
      assert.equal(typeof def.color, 'string');
      assert.equal(typeof def.textColor, 'string');
      assert.equal(typeof def.fontFamily, 'string');
      assert.equal(typeof def.isBold, 'boolean');
      assert.equal(typeof def.isItalic, 'boolean');
      assert.equal(typeof def.bgColor, 'string');
      assert.equal(typeof def.flipX, 'boolean');
      assert.equal(typeof def.flipY, 'boolean');
      assert.equal(typeof def.textAlign, 'string');
      assert.equal(typeof def.textVAlign, 'string');
      assert.equal(def.zIndex, 0);
      assert.equal(def.rotation, 0);
    }
    reportCase('TC_VAL_003', 'Validation', 'DEFAULT_OBJECT_STYLE completeness across 7 M2 types', `allPresent=true, types=${types.length}`);
  });

  test('TC_VAL_004 | Canvas positions allow scrolling into negative space while clamping extreme values', () => {
    const out = {
      neg: clampCoord(-450),
      round: clampCoord(123.7),
      max: clampCoord(999999),
      min: clampCoord(-999999),
      nan: clampCoord('NaN', 80),
      inf: clampCoord(Infinity, 50),
    };
    assert.deepEqual(out, { neg: -450, round: 124, max: 100000, min: -100000, nan: 80, inf: 50 });
    reportCase('TC_VAL_004', 'Validation', 'clampCoord boundary & non-finite fallback', JSON.stringify(out));
  });

  test('TC_VAL_005 | Shape sizes stay within safe limits while connector arrows can point any direction', () => {
    const out = {
      stickyMin: clampObjectSize('sticky', 10, 10),
      halfMin: clampObjectSize('halfcircle', 10, 10),
      textMin: clampObjectSize('text', 20, 10),
      frameMin: clampObjectSize('frame', 50, 50),
      rectMax: clampObjectSize('rect', 99999, 99999),
      rectNaN: clampObjectSize('rect', 'bad', undefined),
      connNeg: clampObjectSize('connector', -240, -80),
      connZero: clampObjectSize('connector', 0, 0),
      connNaN: clampObjectSize('connector', 'bad', 'bad'),
    };
    assert.deepEqual(out, {
      stickyMin: { w: 60, h: 40 },
      halfMin: { w: 60, h: 40 },
      textMin: { w: 40, h: 28 },
      frameMin: { w: 120, h: 80 },
      rectMax: { w: 4000, h: 4000 },
      rectNaN: { w: 220, h: 140 },
      connNeg: { w: -240, h: -80 },
      connZero: { w: 180, h: 0 },
      connNaN: { w: 180, h: 0 },
    });
    reportCase('TC_VAL_005', 'Validation', 'Object size clamping & connector signed deltas', JSON.stringify(out));
  });

  test('TC_VAL_006 | Rotation angles stay cleanly within 0 to 359 degrees', () => {
    const out = [
      normalizeRotation(0),
      normalizeRotation(360),
      normalizeRotation(-45),
      normalizeRotation(405.4),
      normalizeRotation(-721),
      normalizeRotation('bad'),
    ];
    assert.deepEqual(out, [0, 0, 315, 45, 359, 0]);
    reportCase('TC_VAL_006', 'Validation', 'Rotation wrapping into 0..359 integer range', JSON.stringify(out));
  });

  test('TC_VAL_007 | Font size controls and +/- buttons stay within 10px to 96px', () => {
    const clamped = [clampFontSize(0), clampFontSize(-5), clampFontSize(6), clampFontSize(24.6), clampFontSize(200), clampFontSize('x')];
    assert.deepEqual(clamped, [0, 0, 10, 25, 96, 0]);
    const stepped = {
      stickyPlus: stepFontSize(0, 'sticky', 2),
      stickyMinus: stepFontSize(0, 'sticky', -2),
      textPlus: stepFontSize(0, 'text', 2),
      framePlus: stepFontSize(0, 'frame', 2),
      minClamp: stepFontSize(10, 'sticky', -4),
      maxClamp: stepFontSize(94, 'text', 10),
      defaultDelta: stepFontSize(14, 'frame'),
      zeroDelta: stepFontSize(14, 'sticky', 0),
    };
    assert.deepEqual(stepped, { stickyPlus: 16, stickyMinus: 12, textPlus: 20, framePlus: 15, minClamp: 10, maxClamp: 96, defaultDelta: 16, zeroDelta: 14 });
    reportCase('TC_VAL_007', 'Validation', 'Font size clamping & +/- stepping from type defaults', `clamped=${JSON.stringify(clamped)}, stepped=${JSON.stringify(stepped)}`);
  });

  test('TC_VAL_008 | Color settings accept hex colors and block harmful script or CSS text', () => {
    const req = {
      hex6: normalizeColor('#ff00aa'),
      hex3: normalizeColor('#abc'),
      xss: normalizeColor('javascript:alert(1)', '#0F172A'),
      cssInj: normalizeColor('#fff; background:url(x)', '#0F172A'),
    };
    const opt = {
      empty: normalizeOptionalColor(''),
      none: normalizeOptionalColor('none'),
      transparent: normalizeOptionalColor('transparent'),
      xss: normalizeOptionalColor('javascript:alert(1)'),
      hex3: normalizeOptionalColor('#abc'),
      hex6: normalizeOptionalColor('#1e293b'),
    };
    assert.deepEqual(req, { hex6: '#FF00AA', hex3: '#ABC', xss: '#0F172A', cssInj: '#0F172A' });
    assert.deepEqual(opt, { empty: '', none: '', transparent: '', xss: '', hex3: '#ABC', hex6: '#1E293B' });
    reportCase('TC_VAL_008', 'Security', 'Hex color sanitization & CSS/XSS rejection', `required=${JSON.stringify(req)}, optional=${JSON.stringify(opt)}`);
  });

  test('TC_VAL_009 | Horizontal and vertical text alignment options reject unsupported values', () => {
    const horiz = {
      left: normalizeTextAlign('left'),
      center: normalizeTextAlign('CENTER'),
      right: normalizeTextAlign('Right'),
      empty: normalizeTextAlign(''),
      invalid: normalizeTextAlign('justify'),
      fallback: normalizeTextAlign('bad', 'center'),
      nullVal: normalizeTextAlign(null),
    };
    const vert = {
      top: normalizeTextVAlign('top'),
      middle: normalizeTextVAlign('MIDDLE'),
      bottom: normalizeTextVAlign('Bottom'),
      empty: normalizeTextVAlign(''),
      invalid: normalizeTextVAlign('baseline'),
      fallback: normalizeTextVAlign('bad', 'middle'),
      nullVal: normalizeTextVAlign(null),
    };
    assert.deepEqual(horiz, { left: 'left', center: 'center', right: 'right', empty: '', invalid: '', fallback: 'center', nullVal: '' });
    assert.deepEqual(vert, { top: 'top', middle: 'middle', bottom: 'bottom', empty: '', invalid: '', fallback: 'middle', nullVal: '' });
    reportCase('TC_VAL_009', 'Validation', 'Horizontal & vertical text alignment sanitization', `h=${JSON.stringify(horiz)}, v=${JSON.stringify(vert)}`);
  });

  test('TC_VAL_010 | Bold, italic, and flip flags convert cleanly between database numbers and booleans', () => {
    const out = {
      t: [toBool(true), toBool(1), toBool('1'), toBool('true')],
      f: [toBool(false), toBool(0), toBool('0'), toBool('false'), toBool(null), toBool(undefined)],
    };
    assert.deepEqual(out, { t: [true, true, true, true], f: [false, false, false, false, false, false] });
    reportCase('TC_VAL_010', 'Validation', 'MySQL TINYINT/string -> strict JS boolean', JSON.stringify(out));
  });

  test('TC_VAL_011 | Layer stack numbers stay within safe integer bounds', () => {
    const out = [normalizeZIndex(5.7), normalizeZIndex('bad', 3), normalizeZIndex(99999999), normalizeZIndex(-99999999)];
    assert.deepEqual(out, [6, 3, 1000000, -1000000]);
    reportCase('TC_VAL_011', 'Validation', 'Layer zIndex rounding & clamping (-1M..1M)', JSON.stringify(out));
  });

  test('TC_VAL_012 | Board templates parse safely even when empty or formatted differently by MySQL/MariaDB', () => {
    const out = {
      arr: parseJsonArray([{ id: 1 }]),
      str: parseJsonArray('[{"type":"sticky"}]'),
      obj: parseJsonArray('{"not":"array"}'),
      bad: parseJsonArray('{broken'),
      nil: parseJsonArray(null),
      num: parseJsonArray(42),
    };
    assert.deepEqual(out, { arr: [{ id: 1 }], str: [{ type: 'sticky' }], obj: [], bad: [], nil: [], num: [] });
    reportCase('TC_VAL_012', 'Validation', 'Template JSON array parsing across MySQL/MariaDB formats', JSON.stringify(out));
  });
});
