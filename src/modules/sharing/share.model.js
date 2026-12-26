/**
 * Board sharing, membership, and invite link SQL data-access queries.
 * @module modules/sharing/share.model
 */
import { pool } from '../../database/pool.js';

/**
 * Lists all members of a board ordered by RBAC rank then display name.
 * @param {string} boardId
 * @returns {Promise<Array<object>>}
 */
export async function listBoardMembers(boardId) {
  const [members] = await pool.query(
    `SELECT u.id AS userId, u.name, u.email, u.color, bm.role
     FROM board_members bm
     INNER JOIN users u ON u.id = bm.user_id
     WHERE bm.board_id = ?
     ORDER BY FIELD(bm.role, 'owner', 'editor', 'commenter', 'viewer'), u.name ASC`,
    [boardId],
  );
  return members;
}

/**
 * Lists active (unexpired) invite links for a board.
 * @param {string} boardId
 * @returns {Promise<Array<object>>}
 */
export async function listActiveShareLinks(boardId) {
  const [links] = await pool.query(
    `SELECT token, role, expires_at AS expiresAt, created_at AS createdAt
     FROM share_links
     WHERE board_id = ? AND expires_at > ?
     ORDER BY created_at DESC`,
    [boardId, Date.now()],
  );
  return links;
}

/**
 * Finds a user ID by email address.
 * @param {string} email
 * @returns {Promise<string|null>}
 */
export async function findUserIdByEmail(email) {
  const [rows] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  return rows[0]?.id || null;
}

/**
 * Finds an existing member's role on a board.
 * @param {string} boardId
 * @param {string} userId
 * @returns {Promise<string|null>}
 */
export async function findBoardMemberRole(boardId, userId) {
  const [rows] = await pool.query(
    'SELECT role FROM board_members WHERE board_id = ? AND user_id = ?',
    [boardId, userId],
  );
  return rows[0]?.role || null;
}

/**
 * Finds a member's role and email for safe removal validation and logging.
 * @param {string} boardId
 * @param {string} userId
 * @returns {Promise<{role: string, email: string|null}|null>}
 */
export async function findBoardMemberWithEmail(boardId, userId) {
  const [rows] = await pool.query(
    `SELECT bm.role, u.email
     FROM board_members bm
     LEFT JOIN users u ON u.id = bm.user_id
     WHERE bm.board_id = ? AND bm.user_id = ?`,
    [boardId, userId],
  );
  return rows[0] || null;
}

/**
 * Inserts or updates a member's board role while preserving original invited_by.
 * @param {string} boardId
 * @param {string} userId
 * @param {string} role
 * @param {string|null} invitedBy
 * @returns {Promise<void>}
 */
export async function upsertBoardMember(boardId, userId, role, invitedBy) {
  await pool.query(
    `INSERT INTO board_members (board_id, user_id, role, invited_by)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       role = VALUES(role),
       invited_by = COALESCE(invited_by, VALUES(invited_by))`,
    [boardId, userId, role, invitedBy],
  );
}

/**
 * Updates an existing board member's role when upgrading via invite link.
 * @param {string} boardId
 * @param {string} userId
 * @param {string} role
 * @param {string|null} invitedBy
 * @returns {Promise<void>}
 */
export async function upgradeBoardMemberRole(boardId, userId, role, invitedBy) {
  await pool.query(
    'UPDATE board_members SET role = ?, invited_by = COALESCE(invited_by, ?) WHERE board_id = ? AND user_id = ?',
    [role, invitedBy, boardId, userId],
  );
}

/**
 * Removes a member from a board.
 * @param {string} boardId
 * @param {string} userId
 * @returns {Promise<void>}
 */
export async function deleteBoardMember(boardId, userId) {
  await pool.query('DELETE FROM board_members WHERE board_id = ? AND user_id = ?', [boardId, userId]);
}

/**
 * Inserts a new board invite link.
 * @param {string} token
 * @param {string} boardId
 * @param {string} role
 * @param {string} createdBy
 * @param {number} expiresAt
 * @returns {Promise<void>}
 */
export async function insertShareLink(token, boardId, role, createdBy, expiresAt) {
  await pool.query(
    'INSERT INTO share_links (token, board_id, role, created_by, expires_at) VALUES (?, ?, ?, ?, ?)',
    [token, boardId, role, createdBy, expiresAt],
  );
}

/**
 * Updates the role on an active (unexpired) invite link scoped to a board.
 * @param {string} boardId
 * @param {string} token
 * @param {string} role
 * @returns {Promise<number>} Number of updated rows.
 */
export async function updateShareLinkRole(boardId, token, role) {
  const [result] = await pool.query(
    'UPDATE share_links SET role = ? WHERE token = ? AND board_id = ? AND expires_at > ?',
    [role, token, boardId, Date.now()],
  );
  return result.affectedRows;
}

/**
 * Deletes an invite link scoped to a board.
 * @param {string} boardId
 * @param {string} token
 * @returns {Promise<number>} Number of deleted rows.
 */
export async function deleteShareLink(boardId, token) {
  const [result] = await pool.query(
    'DELETE FROM share_links WHERE token = ? AND board_id = ?',
    [token, boardId],
  );
  return result.affectedRows;
}

/**
 * Loads preview details for a share token.
 * @param {string} token
 * @returns {Promise<object|null>}
 */
export async function findShareLinkPreview(token) {
  const [rows] = await pool.query(
    `SELECT
       sl.board_id AS boardId,
       sl.role,
       sl.expires_at AS expiresAt,
       b.name AS boardName,
       u.name AS sharedByName
     FROM share_links sl
     INNER JOIN boards b ON b.id = sl.board_id
     LEFT JOIN users u ON u.id = sl.created_by
     WHERE sl.token = ?`,
    [token],
  );
  return rows[0] || null;
}

/**
 * Loads minimal invite link fields for joining a board.
 * @param {string} token
 * @returns {Promise<object|null>}
 */
export async function findShareLinkForJoin(token) {
  const [rows] = await pool.query(
    'SELECT board_id AS boardId, role, created_by AS createdBy, expires_at AS expiresAt FROM share_links WHERE token = ?',
    [token],
  );
  return rows[0] || null;
}
