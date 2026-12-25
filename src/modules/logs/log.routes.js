/**
 * Activity and audit log routes.
 * @module modules/logs/log.routes
 */
import { Router } from 'express';
import { requireAuth, requireBoardRole } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import { listBoardLogsController, listAuditLogsController } from './log.controller.js';

const router = Router();

router.get('/api/boards/:boardId/logs', requireAuth, requireBoardRole('viewer'), asyncHandler(listBoardLogsController));
router.get('/api/audit-logs', requireAuth, asyncHandler(listAuditLogsController));

export default router;
