/**
 * Express routes for M4 version history, restore points, and snapshot compaction.
 * @module modules/history/history.routes
 */
import { Router } from 'express';
import { requireAuth, requireBoardRole } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import {
  listVersionsController,
  createVersionController,
  restoreVersionController,
  compactBoardController,
} from './history.controller.js';

const router = Router();

router.get('/api/boards/:boardId/versions', requireAuth, requireBoardRole('viewer'), asyncHandler(listVersionsController));
router.post('/api/boards/:boardId/versions', requireAuth, requireBoardRole('editor'), asyncHandler(createVersionController));
router.post('/api/boards/:boardId/versions/:versionId/restore', requireAuth, requireBoardRole('editor'), asyncHandler(restoreVersionController));
router.post('/api/boards/:boardId/compact', requireAuth, requireBoardRole('owner'), asyncHandler(compactBoardController));

export default router;
