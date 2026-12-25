/**
 * Workspace SQL data-access queries.
 * @module modules/workspaces/workspace.model
 */
import { pool } from '../../database/pool.js';

/**
 * Lists all workspaces a user belongs to with per-user accessible board counts.
 * @param {string} userId
 * @returns {Promise<Array<object>>}
 */
export async function listUserWorkspaces(userId) {
  const [workspaces] = await pool.query(
    `SELECT
       w.id,
       w.name,
       w.owner_id AS ownerId,
       wm.role,
       w.created_at AS createdAt,
       (
         SELECT COUNT(*)
         FROM boards b
         INNER JOIN board_members bm ON bm.board_id = b.id
         WHERE b.workspace_id = w.id AND bm.user_id = ?
       ) AS boardCount
     FROM workspaces w
     INNER JOIN workspace_members wm ON wm.workspace_id = w.id
     WHERE wm.user_id = ?
     ORDER BY w.created_at ASC, w.name ASC`,
    [userId, userId],
  );
  return workspaces;
}

/**
 * Inserts a new workspace and assigns the creator as owner inside one transaction.
 * @param {string} wsId
 * @param {string} name
 * @param {string} ownerId
 * @returns {Promise<void>}
 */
export async function createWorkspaceRecord(wsId, name, ownerId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      'INSERT INTO workspaces (id, name, owner_id) VALUES (?, ?, ?)',
      [wsId, name, ownerId],
    );
    await conn.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')",
      [wsId, ownerId],
    );
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Finds a workspace and the given user's membership role.
 * @param {string} workspaceId
 * @param {string} userId
 * @returns {Promise<{name: string, role: string}|null>}
 */
export async function findWorkspaceMembership(workspaceId, userId) {
  const [rows] = await pool.query(
    `SELECT w.name, wm.role
     FROM workspaces w
     INNER JOIN workspace_members wm ON wm.workspace_id = w.id
     WHERE w.id = ? AND wm.user_id = ?`,
    [workspaceId, userId],
  );
  return rows[0] || null;
}

/**
 * Renames a workspace.
 * @param {string} workspaceId
 * @param {string} name
 * @returns {Promise<void>}
 */
export async function renameWorkspaceRecord(workspaceId, name) {
  await pool.query('UPDATE workspaces SET name = ? WHERE id = ?', [name, workspaceId]);
}

/**
 * Assigns any unassigned boards owned by a user to the specified workspace.
 * @param {string} userId
 * @param {string} workspaceId
 * @returns {Promise<void>}
 */
export async function assignUnassignedBoardsToWorkspace(userId, workspaceId) {
  await pool.query(
    'UPDATE boards SET workspace_id = ? WHERE owner_id = ? AND workspace_id IS NULL',
    [workspaceId, userId],
  );
}

/**
 * Moves boards to a fallback workspace and deletes the target workspace atomically.
 * @param {string} workspaceId
 * @param {string} fallbackWorkspaceId
 * @returns {Promise<void>}
 */
export async function deleteWorkspaceAndMoveBoards(workspaceId, fallbackWorkspaceId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      'UPDATE boards SET workspace_id = ? WHERE workspace_id = ?',
      [fallbackWorkspaceId, workspaceId],
    );
    await conn.query('DELETE FROM workspace_members WHERE workspace_id = ?', [workspaceId]);
    await conn.query('DELETE FROM workspaces WHERE id = ?', [workspaceId]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
