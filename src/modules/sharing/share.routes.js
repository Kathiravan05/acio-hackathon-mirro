/**
 * Board sharing and invite-link routes.
 * @module modules/sharing/share.routes
 */
import { Router } from 'express';
import { requireAuth, requireBoardRole } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import {
  getAccessController,
  inviteMemberController,
  removeMemberController,
  createShareLinkController,
  updateShareLinkController,
  revokeShareLinkController,
  previewShareLinkController,
  joinShareLinkController,
} from './share.controller.js';

const router = Router();

router.get('/api/boards/:boardId/access', requireAuth, requireBoardRole('viewer'), asyncHandler(getAccessController));
router.post('/api/boards/:boardId/members', requireAuth, requireBoardRole('owner'), asyncHandler(inviteMemberController));
router.delete(
  '/api/boards/:boardId/members/:userId',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(removeMemberController),
);
router.post(
  '/api/boards/:boardId/share-links',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(createShareLinkController),
);
router.patch(
  '/api/boards/:boardId/share-links/:token',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(updateShareLinkController),
);
router.delete(
  '/api/boards/:boardId/share-links/:token',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(revokeShareLinkController),
);
router.get('/api/share/:token', asyncHandler(previewShareLinkController));
router.post('/api/share/:token/join', requireAuth, asyncHandler(joinShareLinkController));

export default router;
