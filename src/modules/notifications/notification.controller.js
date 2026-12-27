/**
 * HTTP controllers for per-user in-app notifications (M5).
 * @module modules/notifications/notification.controller
 */
import {
  getMyNotifications,
  readNotification,
  readAllNotifications,
} from './notification.service.js';

export async function listNotificationsController(req, res) {
  const limit = Number(req.query?.limit || 40);
  const { status, body } = await getMyNotifications(req.user.id, limit);
  res.status(status).json(body);
}

export async function markNotificationReadController(req, res) {
  const { status, body } = await readNotification(req.user.id, req.params.notificationId);
  res.status(status).json(body);
}

export async function markAllNotificationsReadController(req, res) {
  const { status, body } = await readAllNotifications(req.user.id);
  res.status(status).json(body);
}
