/**
 * Business logic for private per-user in-app notifications (M5).
 * @module modules/notifications/notification.service
 */
import { makeId } from '../../utils/crypto.js';
import { defaultRoomManager } from '../realtime/realtime.rooms.js';
import {
  insertNotification,
  listNotificationsForUser,
  countUnreadNotifications,
  markNotificationRead,
  markAllNotificationsRead,
} from './notification.model.js';

/**
 * Persists a notification and pushes it live to any open WebSocket tab of the recipient.
 * Wrapped defensively in callers that consider notification delivery best-effort.
 *
 * @param {object} input
 * @returns {Promise<object>}
 */
export async function createAndPushNotification({
  userId,
  actorId = null,
  actorName = null,
  actorColor = null,
  boardId = null,
  boardName = null,
  commentId = null,
  type,
  title,
  body = '',
}) {
  const id = makeId('ntf');
  const createdAt = Date.now();
  const safeTitle = String(title || '').trim().slice(0, 160);
  const safeBody = String(body || '').trim().slice(0, 255);

  await insertNotification({
    id,
    userId,
    actorId,
    boardId,
    commentId,
    type: String(type || 'info').slice(0, 32),
    title: safeTitle,
    body: safeBody,
    createdAt,
  });

  const payload = {
    id,
    userId,
    actorId,
    actorName,
    actorColor,
    boardId,
    boardName,
    commentId,
    type: String(type || 'info').slice(0, 32),
    title: safeTitle,
    body: safeBody,
    isRead: false,
    createdAt,
  };

  if (typeof defaultRoomManager.notifyUser === 'function') {
    defaultRoomManager.notifyUser(userId, {
      type: 'notification:new',
      notification: payload,
    });
  }

  return payload;
}

/**
 * Returns the authenticated user's notifications and unread count.
 * @param {string} userId
 * @param {number} [limit=40]
 * @returns {Promise<{status: number, body: object}>}
 */
export async function getMyNotifications(userId, limit = 40) {
  const [notifications, unreadCount] = await Promise.all([
    listNotificationsForUser(userId, limit),
    countUnreadNotifications(userId),
  ]);
  return { status: 200, body: { notifications, unreadCount } };
}

/**
 * Marks one notification owned by the user as read.
 * @param {string} userId
 * @param {string} notificationId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function readNotification(userId, notificationId) {
  const affected = await markNotificationRead(userId, notificationId);
  if (affected === 0) {
    return { status: 404, body: { error: 'Notification not found.' } };
  }
  const unreadCount = await countUnreadNotifications(userId);
  return { status: 200, body: { ok: true, unreadCount } };
}

/**
 * Marks all unread notifications owned by the user as read.
 * @param {string} userId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function readAllNotifications(userId) {
  const updated = await markAllNotificationsRead(userId);
  return { status: 200, body: { ok: true, updated, unreadCount: 0 } };
}
