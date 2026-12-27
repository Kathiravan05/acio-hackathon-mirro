/**
 * M6 AI Facilitator API routes with server-side RBAC enforcement.
 * @module modules/ai/ai.routes
 */
import { Router } from 'express';
import { requireBoardAccess } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import {
  clusterController,
  diagramController,
  summarizeController,
  critiqueController,
  voiceController,
  listAiJobsController,
  getAiJobController,
  undoAiJobController,
  redoAiJobController,
  cancelAiJobController,
  getAiUsageController,
} from './ai.controller.js';

const router = Router();

router.get('/api/boards/:boardId/ai/jobs', requireBoardAccess('viewer'), asyncHandler(listAiJobsController));
router.get('/api/boards/:boardId/ai/usage', requireBoardAccess('viewer'), asyncHandler(getAiUsageController));
router.get('/api/boards/:boardId/ai/jobs/:jobId', requireBoardAccess('viewer'), asyncHandler(getAiJobController));

router.post('/api/boards/:boardId/ai/cluster', requireBoardAccess('editor'), asyncHandler(clusterController));
router.post('/api/boards/:boardId/ai/diagram', requireBoardAccess('editor'), asyncHandler(diagramController));
router.post('/api/boards/:boardId/ai/summarize', requireBoardAccess('viewer'), asyncHandler(summarizeController));
router.post('/api/boards/:boardId/ai/critique', requireBoardAccess('commenter'), asyncHandler(critiqueController));
router.post('/api/boards/:boardId/ai/voice', requireBoardAccess('editor'), asyncHandler(voiceController));

router.post('/api/boards/:boardId/ai/jobs/:jobId/cancel', requireBoardAccess('viewer'), asyncHandler(cancelAiJobController));
router.post('/api/boards/:boardId/ai/jobs/:jobId/undo', requireBoardAccess('commenter'), asyncHandler(undoAiJobController));
router.post('/api/boards/:boardId/ai/jobs/:jobId/redo', requireBoardAccess('commenter'), asyncHandler(redoAiJobController));

export default router;
