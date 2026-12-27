/**
 * Board object SQL data-access queries.
 * @module modules/objects/object.model
 */
import { pool } from '../../database/pool.js';

const OBJECT_SELECT_SQL = `SELECT id, board_id AS boardId, type, x, y, w, h, text, color,
       rotation, text_color AS textColor, font_family AS fontFamily, font_size AS fontSize,
       is_bold AS isBold, is_italic AS isItalic, bg_color AS bgColor,
       flip_x AS flipX, flip_y AS flipY, text_align AS textAlign, text_valign AS textVAlign,
       z_index AS zIndex`;

/**
 * Lists all objects on a board ordered by z-index ascending, then creation order.
 * @param {string} boardId
 * @returns {Promise<Array<object>>}
 */
export async function listBoardObjects(boardId) {
  const [rows] = await pool.query(
    `${OBJECT_SELECT_SQL}
     FROM board_objects
     WHERE board_id = ?
     ORDER BY z_index ASC, id ASC`,
    [boardId],
  );
  return rows;
}

/**
 * Finds a single board object scoped to a board ID.
 * @param {string} boardId
 * @param {string} objectId
 * @returns {Promise<object|null>}
 */
export async function findBoardObject(boardId, objectId) {
  const [rows] = await pool.query(
    `${OBJECT_SELECT_SQL} FROM board_objects WHERE id = ? AND board_id = ?`,
    [objectId, boardId],
  );
  return rows[0] || null;
}

/**
 * Finds type and text for activity log formatting prior to deletion.
 * @param {string} boardId
 * @param {string} objectId
 * @returns {Promise<{type: string, text: string}|null>}
 */
export async function findBoardObjectSummary(boardId, objectId) {
  const [rows] = await pool.query(
    'SELECT type, text FROM board_objects WHERE id = ? AND board_id = ?',
    [objectId, boardId],
  );
  return rows[0] || null;
}

/**
 * Returns the current highest z_index value on a board (-1 when empty).
 * @param {string} boardId
 * @param {import('mysql2/promise').Pool | import('mysql2/promise').PoolConnection} [executor=pool]
 * @returns {Promise<number>}
 */
export async function getMaxBoardZIndex(boardId, executor = pool) {
  const [rows] = await executor.query(
    'SELECT COALESCE(MAX(z_index), -1) AS maxZ FROM board_objects WHERE board_id = ?',
    [boardId],
  );
  return Number(rows[0]?.maxZ ?? -1);
}

/**
 * Inserts a new board object row.
 * @param {object} obj
 * @returns {Promise<void>}
 */
export async function insertBoardObject(obj) {
  await pool.query(
    `INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color, rotation, text_color, font_family, font_size, is_bold, is_italic, bg_color, flip_x, flip_y, text_align, text_valign, z_index)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      obj.id,
      obj.boardId,
      obj.type,
      obj.x,
      obj.y,
      obj.w,
      obj.h,
      obj.text,
      obj.color,
      obj.rotation,
      obj.textColor,
      obj.fontFamily,
      obj.fontSize,
      obj.isBold ? 1 : 0,
      obj.isItalic ? 1 : 0,
      obj.bgColor,
      obj.flipX ? 1 : 0,
      obj.flipY ? 1 : 0,
      obj.textAlign,
      obj.textVAlign,
      obj.zIndex,
    ],
  );
}

/**
 * Updates selected columns on a single board object.
 * @param {string} boardId
 * @param {string} objectId
 * @param {string[]} fields
 * @param {Array<unknown>} values
 * @returns {Promise<void>}
 */
export async function updateBoardObjectFields(boardId, objectId, fields, values) {
  await pool.query(
    `UPDATE board_objects SET ${fields.join(', ')} WHERE id = ? AND board_id = ?`,
    [...values, objectId, boardId],
  );
}

/**
 * Deletes a single board object scoped to a board ID.
 * @param {string} boardId
 * @param {string} objectId
 * @returns {Promise<void>}
 */
export async function deleteBoardObjectRecord(boardId, objectId) {
  await pool.query('DELETE FROM board_objects WHERE id = ? AND board_id = ?', [objectId, boardId]);
}
