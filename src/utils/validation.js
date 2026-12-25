/**
 * Pure input validation, sanitization, and normalization utilities.
 * Zero database or Express dependencies so they can be unit-tested in isolation.
 */
import {
  ALLOWED_FONTS,
  ALLOWED_TEXT_ALIGNS,
  ALLOWED_TEXT_VALIGNS,
  DEFAULT_OBJECT_STYLE,
} from '../constants/board.constants.js';

/**
 * Safely parses JSON array columns returned as strings (MariaDB) or arrays (MySQL 8).
 *
 * @param {unknown} val - Raw column value.
 * @returns {Array<any>} Parsed array, or empty array on invalid/non-array values.
 */
export function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Clamps world-space X/Y coordinates to [-100000, 100000] rounded integers.
 *
 * @param {unknown} val - Incoming coordinate value.
 * @param {number} [fallback=80] - Value returned when input is non-finite.
 * @returns {number} Safe integer world coordinate.
 */
export function clampCoord(val, fallback = 80) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100000, Math.max(-100000, Math.round(n)));
}

/**
 * Normalizes rotation degrees into an integer within [0, 359].
 *
 * @param {unknown} deg - Incoming rotation angle in degrees.
 * @returns {number} Normalized integer angle (0 when invalid).
 */
export function normalizeRotation(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return 0;
  return ((Math.round(n) % 360) + 360) % 360;
}

/**
 * Normalizes a font family identifier to a supported key (fallback: 'sans').
 *
 * @param {unknown} font - Incoming font identifier.
 * @returns {string} Validated font family key.
 */
export function normalizeFontFamily(font) {
  const key = String(font || '').trim().toLowerCase();
  return ALLOWED_FONTS.has(key) ? key : 'sans';
}

/**
 * Normalizes horizontal text alignment ('' defers to each object type's default).
 *
 * @param {unknown} val - Incoming alignment value.
 * @param {string} [fallback=''] - Returned when value is missing or unsupported.
 * @returns {string} 'left', 'center', 'right', or fallback.
 */
export function normalizeTextAlign(val, fallback = '') {
  const key = String(val ?? '').trim().toLowerCase();
  return ALLOWED_TEXT_ALIGNS.has(key) ? key : fallback;
}

/**
 * Normalizes vertical text alignment ('' defers to each object type's default).
 *
 * @param {unknown} val - Incoming vertical alignment value.
 * @param {string} [fallback=''] - Returned when value is missing or unsupported.
 * @returns {string} 'top', 'middle', 'bottom', or fallback.
 */
export function normalizeTextVAlign(val, fallback = '') {
  const key = String(val ?? '').trim().toLowerCase();
  return ALLOWED_TEXT_VALIGNS.has(key) ? key : fallback;
}

/**
 * Clamps explicit font sizes to [10, 96] px. Returns 0 for auto-size per object type.
 *
 * @param {unknown} size - Requested font size in pixels.
 * @returns {number} 0 (auto) or integer in [10, 96].
 */
export function clampFontSize(size) {
  const n = Number(size);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(96, Math.max(10, Math.round(n)));
}

/**
 * Steps a font size up or down from its current value (or type default when 0/auto).
 *
 * @param {number} currentSize - Current stored font size (0 means auto).
 * @param {string} type - Object type used to look up the auto default.
 * @param {number} [delta=2] - Signed pixel increment (e.g., +2 or -2).
 * @returns {number} Clamped integer pixel size in [10, 96].
 */
export function stepFontSize(currentSize, type, delta = 2) {
  const defSize = type === 'text' ? 18 : type === 'frame' ? 13 : 14;
  const base = Number(currentSize) >= 10 ? Number(currentSize) : defSize;
  return Math.min(96, Math.max(10, Math.round(base + Number(delta || 0))));
}

/**
 * Converts MySQL TINYINT (0/1), strings, or booleans into a strict JS boolean.
 *
 * @param {unknown} val - Database or request boolean-like value.
 * @returns {boolean}
 */
export function toBool(val) {
  return val === true || val === 1 || val === '1' || val === 'true';
}

/**
 * Normalizes a layer stacking index integer within [-1,000,000, 1,000,000].
 *
 * @param {unknown} val - Incoming zIndex value.
 * @param {number} [fallback=0] - Default when input is non-finite.
 * @returns {number}
 */
export function normalizeZIndex(val, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1000000, Math.max(-1000000, Math.round(n)));
}

/**
 * Accepts safe hex colors (#RGB or #RRGGBB) and uppercases them; falls back otherwise
 * to prevent CSS/HTML injection through color fields.
 *
 * @param {unknown} color - Incoming color string.
 * @param {string} [fallback='#0F172A'] - Safe default hex color.
 * @returns {string} Uppercase hex color string.
 */
export function normalizeColor(color, fallback = '#0F172A') {
  const raw = String(color || '').trim();
  if (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(raw)) {
    return raw.toUpperCase();
  }
  return fallback;
}

/**
 * Sanitizes an optional highlight/background color where empty/'none'/'transparent' clears it.
 *
 * @param {unknown} color - Incoming optional color value.
 * @returns {string} Uppercase hex string, or '' when cleared or invalid.
 */
export function normalizeOptionalColor(color) {
  const raw = String(color ?? '').trim().toLowerCase();
  if (!raw || raw === 'none' || raw === 'transparent') return '';
  if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/.test(raw)) {
    return raw.toUpperCase();
  }
  return '';
}

/**
 * Clamps object dimensions per type. Connectors allow signed deltas so arrows can point
 * in any direction, falling back to default width only when both deltas are zero.
 *
 * @param {string} type - Validated object type.
 * @param {unknown} w - Requested width (or X delta for connectors).
 * @param {unknown} h - Requested height (or Y delta for connectors).
 * @returns {{ w: number, h: number }} Clamped integer dimensions.
 */
export function clampObjectSize(type, w, h) {
  const def = DEFAULT_OBJECT_STYLE[type] || DEFAULT_OBJECT_STYLE.sticky;
  const rawW = Number(w);
  const rawH = Number(h);
  if (type === 'connector') {
    const cw = Number.isFinite(rawW) ? Math.min(100000, Math.max(-100000, Math.round(rawW))) : def.w;
    const ch = Number.isFinite(rawH) ? Math.min(100000, Math.max(-100000, Math.round(rawH))) : def.h;
    return { w: cw === 0 && ch === 0 ? def.w : cw, h: ch };
  }
  const minW = type === 'text' ? 40 : type === 'frame' ? 120 : 60;
  const minH = type === 'text' ? 28 : type === 'frame' ? 80 : 40;
  return {
    w: Math.min(4000, Math.max(minW, Number.isFinite(rawW) ? Math.round(rawW) : def.w)),
    h: Math.min(4000, Math.max(minH, Number.isFinite(rawH) ? Math.round(rawH) : def.h)),
  };
}
