/**
 * Workspace routes.
 * @module modules/workspaces/workspace.routes
 */
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import {
  listWorkspacesController,
  createWorkspaceController,
  renameWorkspaceController,
  deleteWorkspaceController,
} from './workspace.controller.js';

const router = Router();

router.get('/api/workspaces', requireAuth, asyncHandler(listWorkspacesController));
router.post('/api/workspaces', requireAuth, asyncHandler(createWorkspaceController));
router.patch('/api/workspaces/:workspaceId', requireAuth, asyncHandler(renameWorkspaceController));
router.delete('/api/workspaces/:workspaceId', requireAuth, asyncHandler(deleteWorkspaceController));

export default router;
