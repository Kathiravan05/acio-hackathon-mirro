/**
 * Board SQL data-access queries.
 * @module modules/boards/board.model
 */
import { pool } from '../../database/pool.js';

/**
 * Lists all boards accessible to a user with workspace, owner, inviter, and object count metadata.
 * @param {string} userId
 * @returns {Promise<Array<object>>}
 */
export async function listUserBoards(userId) {
  const [boards] = await pool.query(
    `SELECT
       b.id,
       b.name,
       b.bg_color AS bgColor,
       CASE WHEN wm.user_id IS NOT NULL THEN b.workspace_id ELSE NULL END AS workspaceId,
       CASE WHEN wm.user_id IS NOT NULL THEN w.name ELSE NULL END AS workspaceName,
       b.created_at AS createdAt,
       b.updated_at AS updatedAt,
       bm.role,
       owner.name AS ownerName,
       owner.email AS ownerEmail,
       COALESCE(inv.name, owner.name) AS sharedByName,
       COALESCE(inv.email, owner.email) AS sharedByEmail,
       (SELECT COUNT(*) FROM board_objects bo WHERE bo.board_id = b.id) AS objectCount
     FROM boards b
     INNER JOIN board_members bm ON bm.board_id = b.id
     LEFT JOIN workspaces w ON w.id = b.workspace_id
     LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = ?
     LEFT JOIN users owner ON owner.id = b.owner_id
     LEFT JOIN users inv ON inv.id = bm.invited_by
     WHERE bm.user_id = ?
     ORDER BY b.updated_at DESC`,
    [userId, userId],
  );
  return boards;
}

/**
 * Finds a board's basic metadata along with its workspace name.
 * @param {string} boardId
 * @returns {Promise<{name: string, workspaceId: string|null, workspaceName: string|null}|null>}
 */
export async function findBoardWithWorkspace(boardId) {
  const [rows] = await pool.query(
    `SELECT b.name, b.workspace_id AS workspaceId, w.name AS workspaceName
     FROM boards b
     LEFT JOIN workspaces w ON w.id = b.workspace_id
     WHERE b.id = ?`,
    [boardId],
  );
  return rows[0] || null;
}

/**
 * Finds a board's display name.
 * @param {string} boardId
 * @returns {Promise<string|null>}
 */
export async function findBoardName(boardId) {
  const [rows] = await pool.query('SELECT name FROM boards WHERE id = ?', [boardId]);
  return rows[0]?.name || null;
}

/**
 * Creates a board, assigns its owner, and seeds any normalized template objects in one transaction.
 * @param {object} params
 * @param {string} params.boardId
 * @param {string} params.name
 * @param {string} params.ownerId
 * @param {string} params.workspaceId
 * @param {Array<object>} params.objects
 * @returns {Promise<void>}
 */
export async function createBoardWithObjects({ boardId, name, ownerId, workspaceId, objects }) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      'INSERT INTO boards (id, name, owner_id, workspace_id) VALUES (?, ?, ?, ?)',
      [boardId, name, ownerId, workspaceId],
    );
    await conn.query(
      "INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, 'owner')",
      [boardId, ownerId],
    );

    for (const obj of objects) {
      await conn.query(
        `INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color, rotation, text_color, font_family, font_size, is_bold, is_italic, bg_color, flip_x, flip_y, text_align, text_valign, z_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          obj.id,
          boardId,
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

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

const lastBoardTouchSecond = new Map();

function markBoardTouched(boardId, sec = Math.floor(Date.now() / 1000)) {
  if (lastBoardTouchSecond.size > 1000 && !lastBoardTouchSecond.has(boardId)) {
    const oldest = lastBoardTouchSecond.keys().next().value;
    if (oldest !== undefined) lastBoardTouchSecond.delete(oldest);
  }
  lastBoardTouchSecond.set(boardId, sec);
}

/**
 * Updates mutable board metadata columns and bumps updated_at.
 * @param {string} boardId
 * @param {string[]} updates
 * @param {Array<unknown>} values
 * @returns {Promise<void>}
 */
export async function updateBoardFields(boardId, updates, values) {
  await pool.query(
    `UPDATE boards SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [...values, boardId],
  );
  markBoardTouched(boardId);
}

/**
 * Updates the canvas background hex color of a board.
 * @param {string} boardId
 * @param {string} bgColor
 * @returns {Promise<void>}
 */
export async function updateBoardBackgroundColor(boardId, bgColor) {
  await pool.query(
    'UPDATE boards SET bg_color = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [bgColor, boardId],
  );
  markBoardTouched(boardId);
}

/**
 * Bumps a board's updated_at timestamp, coalesced to once per Unix second per board
 * to match MySQL TIMESTAMP precision and prevent hot-row lock contention under bursts.
 * @param {string} boardId
 * @returns {Promise<void>}
 */
export async function touchBoardUpdatedAt(boardId) {
  const sec = Math.floor(Date.now() / 1000);
  if (lastBoardTouchSecond.get(boardId) === sec) {
    return;
  }
  markBoardTouched(boardId, sec);
  try {
    await pool.query('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [boardId]);
  } catch (err) {
    lastBoardTouchSecond.delete(boardId);
    throw err;
  }
}

/**
 * Deletes a board along with its objects, share links, and member rows atomically.
 * @param {string} boardId
 * @returns {Promise<void>}
 */
export async function deleteBoardCascade(boardId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM board_objects WHERE board_id = ?', [boardId]);
    await conn.query('DELETE FROM share_links WHERE board_id = ?', [boardId]);
    await conn.query('DELETE FROM board_members WHERE board_id = ?', [boardId]);
    await conn.query('DELETE FROM boards WHERE id = ?', [boardId]);
    await conn.commit();
    lastBoardTouchSecond.delete(boardId);
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
