/**
 * Board object payload validation helpers.
 * @module modules/objects/object.validation
 */
import {
  ALLOWED_TYPES,
  ALLOWED_FONTS,
  ALLOWED_TEXT_ALIGNS,
  ALLOWED_TEXT_VALIGNS,
} from '../../constants/board.constants.js';

/**
 * Validates optional type, fontFamily, textAlign, and textVAlign fields on an object payload.
 * @param {object} item
 * @returns {string|null} Error message when invalid, otherwise null.
 */
export function validateObjectStyleFields(item) {
  if (item?.type !== undefined && !ALLOWED_TYPES.has(item.type)) {
    return 'Invalid object type. Must be sticky, rect, ellipse, halfcircle, text, connector, or frame.';
  }
  if (item?.fontFamily !== undefined && !ALLOWED_FONTS.has(String(item.fontFamily).trim().toLowerCase())) {
    return 'Invalid fontFamily. Must be sans, serif, mono, rounded, or hand.';
  }
  if (
    item?.textAlign !== undefined &&
    item.textAlign !== '' &&
    !ALLOWED_TEXT_ALIGNS.has(String(item.textAlign).trim().toLowerCase())
  ) {
    return 'Invalid textAlign. Must be left, center, or right.';
  }
  if (
    item?.textVAlign !== undefined &&
    item.textVAlign !== '' &&
    !ALLOWED_TEXT_VALIGNS.has(String(item.textVAlign).trim().toLowerCase())
  ) {
    return 'Invalid textVAlign. Must be top, middle, or bottom.';
  }
  return null;
}

/**
 * Validates a batch create/update/delete request upfront before opening a database transaction.
 * @param {object} body
 * @returns {{error?: string, creates?: Array<object>, updates?: Array<object>, deleteIds?: string[]}}
 */
export function validateBatchPayload(body) {
  const creates = Array.isArray(body?.creates) ? body.creates : [];
  const updates = Array.isArray(body?.updates) ? body.updates : [];
  const deleteIds = Array.isArray(body?.deleteIds)
    ? body.deleteIds.map((d) => String(d || '').trim()).filter(Boolean)
    : [];

  if (creates.length === 0 && updates.length === 0 && deleteIds.length === 0) {
    return { error: 'Provide creates, updates, or deleteIds array.' };
  }
  if (creates.length > 500 || updates.length > 500 || deleteIds.length > 500) {
    return { error: 'Batch limit is 500 items per request.' };
  }
  for (const item of creates) {
    const styleError = validateObjectStyleFields(item);
    if (styleError) return { error: styleError };
  }
  for (const item of updates) {
    const styleError = validateObjectStyleFields(item);
    if (styleError) return { error: styleError };
  }
  return { creates, updates, deleteIds };
}
