/**
 * Best-effort audit and board activity loggers.
 * Failures are logged to stderr so auxiliary logging never breaks primary user mutations.
 * Never pass plaintext passwords or raw session/share tokens into details.
 */
import { pool } from '../database/pool.js';
import { makeId } from './crypto.js';

/**
 * Records a private per-user audit event in user_audit_logs.
 *
 * @param {string|null} userId - Acting user ID (or null for failed unknown-email login).
 * @param {string|null} boardId - Related board ID if applicable.
 * @param {string} action - Dot-namespaced action key (e.g., "auth.login", "board.deleted").
 * @param {string} [details=''] - Human-readable summary (max 255 chars).
 * @returns {Promise<void>}
 */
export async function logUserAudit(userId, boardId, action, details = '') {
  try {
    await pool.query(
      'INSERT INTO user_audit_logs (id, user_id, board_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [
        makeId('aud'),
        userId || null,
        boardId || null,
        String(action || 'event').slice(0, 64),
        String(details || '').slice(0, 255),
        Date.now(),
      ],
    );
  } catch (err) {
    console.error('User audit log write failed:', err.message);
  }
}

/**
 * Records a shared board event in activity_logs and mirrors it to the actor's private audit log.
 *
 * @param {string} boardId - Target board ID.
 * @param {string|null} userId - Acting user ID.
 * @param {string} action - Dot-namespaced action key (e.g., "object.added").
 * @param {string} [details=''] - Human-readable description (max 255 chars).
 * @returns {Promise<void>}
 */
export async function logActivity(boardId, userId, action, details = '') {
  const activityInsert = pool
    .query(
      'INSERT INTO activity_logs (id, board_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [
        makeId('log'),
        boardId,
        userId || null,
        String(action || 'event').slice(0, 64),
        String(details || '').slice(0, 255),
        Date.now(),
      ],
    )
    .catch((err) => {
      console.error('Activity log write failed:', err.message);
    });
  await Promise.all([activityInsert, logUserAudit(userId, boardId, action, details)]);
}
