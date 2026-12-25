/**
 * Board object routes.
 * @module modules/objects/object.routes
 */
import { Router } from 'express';
import { requireAuth, requireBoardRole } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import {
  listObjectsController,
  createObjectController,
  batchObjectsController,
  updateObjectController,
  deleteObjectController,
} from './object.controller.js';

const router = Router();

router.get('/api/boards/:boardId/objects', requireAuth, requireBoardRole('viewer'), asyncHandler(listObjectsController));
router.post('/api/boards/:boardId/objects', requireAuth, requireBoardRole('editor'), asyncHandler(createObjectController));
router.post(
  '/api/boards/:boardId/objects/batch',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(batchObjectsController),
);
router.patch(
  '/api/boards/:boardId/objects/:id',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(updateObjectController),
);
router.delete(
  '/api/boards/:boardId/objects/:id',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(deleteObjectController),
);

export default router;
