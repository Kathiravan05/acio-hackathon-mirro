/**
 * Board routes.
 * @module modules/boards/board.routes
 */
import { Router } from 'express';
import { requireAuth, requireBoardRole } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import {
  listBoardsController,
  createBoardController,
  updateBoardController,
  updateBoardBackgroundController,
  deleteBoardController,
} from './board.controller.js';

const router = Router();

router.get('/api/boards', requireAuth, asyncHandler(listBoardsController));
router.post('/api/boards', requireAuth, asyncHandler(createBoardController));
router.patch('/api/boards/:boardId', requireAuth, requireBoardRole('owner'), asyncHandler(updateBoardController));
router.patch(
  '/api/boards/:boardId/background',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(updateBoardBackgroundController),
);
router.delete('/api/boards/:boardId', requireAuth, requireBoardRole('owner'), asyncHandler(deleteBoardController));

export default router;
