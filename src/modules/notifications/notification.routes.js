/**
 * Express routes for private per-user in-app notifications (M5).
 * @module modules/notifications/notification.routes
 */
import express from 'express';
import { asyncHandler } from '../../middleware/async-handler.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import {
  listNotificationsController,
  markNotificationReadController,
  markAllNotificationsReadController,
} from './notification.controller.js';

const router = express.Router();

router.get('/api/notifications', requireAuth, asyncHandler(listNotificationsController));
router.post('/api/notifications/read-all', requireAuth, asyncHandler(markAllNotificationsReadController));
router.post('/api/notifications/:notificationId/read', requireAuth, asyncHandler(markNotificationReadController));

export default router;
