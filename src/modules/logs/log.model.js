/**
 * Activity and user audit log SQL data-access queries.
 * @module modules/logs/log.model
 */
import { pool } from '../../database/pool.js';

/**
 * Lists recent board activity events visible to all board members.
 * @param {string} boardId
 * @param {number} limit
 * @returns {Promise<Array<object>>}
 */
export async function listBoardActivityLogs(boardId, limit) {
  const [logs] = await pool.query(
    `SELECT
       al.id,
       al.action,
       al.details,
       al.created_at AS createdAt,
       u.name AS userName,
       u.email AS userEmail,
       u.color AS userColor
     FROM activity_logs al
     LEFT JOIN users u ON u.id = al.user_id
     WHERE al.board_id = ?
     ORDER BY al.created_at DESC
     LIMIT ?`,
    [boardId, limit],
  );
  return logs;
}

/**
 * Lists recent private audit events belonging strictly to the authenticated user.
 * @param {string} userId
 * @param {number} limit
 * @returns {Promise<Array<object>>}
 */
export async function listUserAuditLogs(userId, limit) {
  const [logs] = await pool.query(
    `SELECT
       ual.id,
       ual.board_id AS boardId,
       b.name AS boardName,
       ual.action,
       ual.details,
       ual.created_at AS createdAt
     FROM user_audit_logs ual
     LEFT JOIN boards b ON b.id = ual.board_id
     WHERE ual.user_id = ?
     ORDER BY ual.created_at DESC
     LIMIT ?`,
    [userId, limit],
  );
  return logs;
}
