/**
 * MySQL data access for private per-user in-app notifications (M5).
 * @module modules/notifications/notification.model
 */
import { pool } from '../../database/pool.js';

/**
 * Inserts a single notification row.
 * @param {object} n
 * @returns {Promise<void>}
 */
export async function insertNotification({
  id,
  userId,
  actorId = null,
  boardId = null,
  commentId = null,
  type,
  title,
  body = '',
  createdAt = Date.now(),
}) {
  await pool.query(
    `INSERT INTO notifications
       (id, user_id, actor_id, board_id, comment_id, type, title, body, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [id, userId, actorId, boardId, commentId, type, title, body, createdAt],
  );
}

/**
 * Lists recent notifications for a specific user (strictly scoped by user_id).
 * @param {string} userId
 * @param {number} [limit=40]
 * @returns {Promise<Array<object>>}
 */
export async function listNotificationsForUser(userId, limit = 40) {
  const safeLimit = Math.max(1, Math.min(100, Math.round(Number(limit) || 40)));
  const [rows] = await pool.query(
    `SELECT n.id,
            n.user_id AS userId,
            n.actor_id AS actorId,
            n.board_id AS boardId,
            n.comment_id AS commentId,
            n.type,
            n.title,
            n.body,
            n.is_read AS isRead,
            n.created_at AS createdAt,
            u.name AS actorName,
            u.color AS actorColor,
            b.name AS boardName
     FROM notifications n
     LEFT JOIN users u ON u.id = n.actor_id
     LEFT JOIN boards b ON b.id = n.board_id
     WHERE n.user_id = ?
     ORDER BY n.created_at DESC
     LIMIT ?`,
    [userId, safeLimit],
  );
  return rows.map((r) => ({ ...r, isRead: Boolean(r.isRead) }));
}

/**
 * Counts unread notifications for a user.
 * @param {string} userId
 * @returns {Promise<number>}
 */
export async function countUnreadNotifications(userId) {
  const [rows] = await pool.query(
    'SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0',
    [userId],
  );
  return Number(rows?.[0]?.cnt || 0);
}

/**
 * Marks a single notification owned by the user as read.
 * @param {string} userId
 * @param {string} notificationId
 * @returns {Promise<number>}
 */
export async function markNotificationRead(userId, notificationId) {
  const [res] = await pool.query(
    'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
    [notificationId, userId],
  );
  return Number(res?.affectedRows || 0);
}

/**
 * Marks all unread notifications owned by the user as read.
 * @param {string} userId
 * @returns {Promise<number>}
 */
export async function markAllNotificationsRead(userId) {
  const [res] = await pool.query(
    'UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0',
    [userId],
  );
  return Number(res?.affectedRows || 0);
}
