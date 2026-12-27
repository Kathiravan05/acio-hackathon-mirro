/**
 * MySQL data access for M5 threaded board comments & member mention lookups.
 * @module modules/comments/comment.model
 */
import { pool } from '../../database/pool.js';

function parseMentionsJson(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapCommentRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    boardId: row.boardId,
    parentId: row.parentId || null,
    objectId: row.objectId || null,
    anchorX: row.anchorX === null || row.anchorX === undefined ? null : Number(row.anchorX),
    anchorY: row.anchorY === null || row.anchorY === undefined ? null : Number(row.anchorY),
    body: row.body,
    mentions: parseMentionsJson(row.mentionsJson),
    isResolved: Boolean(row.isResolved),
    resolvedBy: row.resolvedBy || null,
    resolvedByName: row.resolvedByName || null,
    resolvedAt: row.resolvedAt === null || row.resolvedAt === undefined ? null : Number(row.resolvedAt),
    authorId: row.authorId || null,
    authorName: row.authorName || 'Former member',
    authorColor: row.authorColor || '#64748B',
    createdAt: Number(row.createdAt || 0),
    updatedAt: Number(row.updatedAt || 0),
  };
}

const SELECT_COMMENT_FIELDS = `
  c.id,
  c.board_id AS boardId,
  c.parent_id AS parentId,
  c.object_id AS objectId,
  c.anchor_x AS anchorX,
  c.anchor_y AS anchorY,
  c.body,
  c.mentions_json AS mentionsJson,
  c.is_resolved AS isResolved,
  c.resolved_by AS resolvedBy,
  ru.name AS resolvedByName,
  c.resolved_at AS resolvedAt,
  c.author_id AS authorId,
  u.name AS authorName,
  u.color AS authorColor,
  c.created_at AS createdAt,
  c.updated_at AS updatedAt
`;

/**
 * Lists all comments & replies on a board ordered chronologically.
 * @param {string} boardId
 * @returns {Promise<Array<object>>}
 */
export async function listBoardComments(boardId) {
  const [rows] = await pool.query(
    `SELECT ${SELECT_COMMENT_FIELDS}
     FROM board_comments c
     LEFT JOIN users u ON u.id = c.author_id
     LEFT JOIN users ru ON ru.id = c.resolved_by
     WHERE c.board_id = ?
     ORDER BY c.created_at ASC`,
    [boardId],
  );
  return rows.map(mapCommentRow);
}

/**
 * Fetches one comment by ID scoped strictly to boardId.
 * @param {string} boardId
 * @param {string} commentId
 * @returns {Promise<object|null>}
 */
export async function findCommentById(boardId, commentId) {
  const [rows] = await pool.query(
    `SELECT ${SELECT_COMMENT_FIELDS}
     FROM board_comments c
     LEFT JOIN users u ON u.id = c.author_id
     LEFT JOIN users ru ON ru.id = c.resolved_by
     WHERE c.board_id = ? AND c.id = ?
     LIMIT 1`,
    [boardId, commentId],
  );
  return mapCommentRow(rows[0] || null);
}

/**
 * Lists current board members for @mention validation & autocomplete (excludes password hashes).
 * @param {string} boardId
 * @returns {Promise<Array<{id: string, name: string, email: string, color: string, role: string}>>}
 */
export async function listBoardMembersForMentions(boardId) {
  const [rows] = await pool.query(
    `SELECT u.id, u.name, u.email, u.color, bm.role
     FROM board_members bm
     JOIN users u ON u.id = bm.user_id
     WHERE bm.board_id = ?
     ORDER BY u.name ASC`,
    [boardId],
  );
  return rows;
}

/**
 * Checks whether a referenced object ID exists on the board.
 * @param {string} boardId
 * @param {string} objectId
 * @returns {Promise<boolean>}
 */
export async function boardObjectExists(boardId, objectId) {
  const [rows] = await pool.query(
    'SELECT id FROM board_objects WHERE board_id = ? AND id = ? LIMIT 1',
    [boardId, objectId],
  );
  return rows.length > 0;
}

/**
 * Looks up a board's display name for notification titles.
 * @param {string} boardId
 * @returns {Promise<string>}
 */
export async function findBoardNameById(boardId) {
  const [rows] = await pool.query('SELECT name FROM boards WHERE id = ? LIMIT 1', [boardId]);
  return String(rows?.[0]?.name || 'Untitled Board');
}

/**
 * Finds distinct author IDs participating in a thread (root + replies).
 * @param {string} boardId
 * @param {string} rootId
 * @returns {Promise<Array<string>>}
 */
export async function listThreadParticipantIds(boardId, rootId) {
  const [rows] = await pool.query(
    `SELECT DISTINCT author_id AS authorId
     FROM board_comments
     WHERE board_id = ? AND (id = ? OR parent_id = ?) AND author_id IS NOT NULL`,
    [boardId, rootId, rootId],
  );
  return rows.map((r) => r.authorId).filter(Boolean);
}

/**
 * Inserts a new root comment or reply row.
 * @param {object} comment
 * @returns {Promise<void>}
 */
export async function insertComment({
  id,
  boardId,
  parentId = null,
  objectId = null,
  anchorX = null,
  anchorY = null,
  body,
  mentions = [],
  authorId,
  now = Date.now(),
}) {
  await pool.query(
    `INSERT INTO board_comments
       (id, board_id, parent_id, object_id, anchor_x, anchor_y, body, mentions_json,
        is_resolved, resolved_by, resolved_at, author_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?, ?)`,
    [
      id,
      boardId,
      parentId,
      objectId,
      anchorX,
      anchorY,
      body,
      JSON.stringify(mentions),
      authorId,
      now,
      now,
    ],
  );
}

/**
 * Updates a comment's text and mention list.
 * @param {string} boardId
 * @param {string} commentId
 * @param {string} body
 * @param {Array<object>} mentions
 * @param {number} [now]
 * @returns {Promise<number>}
 */
export async function updateCommentBody(boardId, commentId, body, mentions = [], now = Date.now()) {
  const [res] = await pool.query(
    `UPDATE board_comments
     SET body = ?, mentions_json = ?, updated_at = ?
     WHERE board_id = ? AND id = ?`,
    [body, JSON.stringify(mentions), now, boardId, commentId],
  );
  return Number(res?.affectedRows || 0);
}

/**
 * Marks a root thread resolved or reopened.
 * @param {string} boardId
 * @param {string} commentId
 * @param {boolean} resolved
 * @param {string} userId
 * @param {number} [now]
 * @returns {Promise<number>}
 */
export async function setCommentResolved(boardId, commentId, resolved, userId, now = Date.now()) {
  const [res] = await pool.query(
    `UPDATE board_comments
     SET is_resolved = ?,
         resolved_by = ?,
         resolved_at = ?,
         updated_at = ?
     WHERE board_id = ? AND id = ?`,
    [
      resolved ? 1 : 0,
      resolved ? userId : null,
      resolved ? now : null,
      now,
      boardId,
      commentId,
    ],
  );
  return Number(res?.affectedRows || 0);
}

/**
 * Deletes a comment (and cascades replies if root).
 * @param {string} boardId
 * @param {string} commentId
 * @returns {Promise<number>}
 */
export async function deleteCommentById(boardId, commentId) {
  const [res] = await pool.query(
    'DELETE FROM board_comments WHERE board_id = ? AND id = ?',
    [boardId, commentId],
  );
  return Number(res?.affectedRows || 0);
}
