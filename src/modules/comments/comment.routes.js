/**
 * Express routes for M5 threaded board comments & @mentions.
 * Viewer can read all comments/mentions; commenter+ can create, reply, edit/delete own, and resolve.
 * @module modules/comments/comment.routes
 */
import express from 'express';
import { asyncHandler } from '../../middleware/async-handler.js';
import { requireAuth, requireBoardRole } from '../../middleware/auth.middleware.js';
import {
  listCommentsController,
  createCommentController,
  editCommentController,
  resolveCommentController,
  deleteCommentController,
} from './comment.controller.js';

const router = express.Router();

router.get('/api/boards/:boardId/comments', requireAuth, requireBoardRole('viewer'), asyncHandler(listCommentsController));
router.post('/api/boards/:boardId/comments', requireAuth, requireBoardRole('commenter'), asyncHandler(createCommentController));
router.patch('/api/boards/:boardId/comments/:commentId', requireAuth, requireBoardRole('commenter'), asyncHandler(editCommentController));
router.patch('/api/boards/:boardId/comments/:commentId/resolve', requireAuth, requireBoardRole('commenter'), asyncHandler(resolveCommentController));
router.delete('/api/boards/:boardId/comments/:commentId', requireAuth, requireBoardRole('commenter'), asyncHandler(deleteCommentController));

export default router;
