/**
 * Evaluation hook routes (env-flag gated for automated grading).
 * @module modules/eval/eval.routes
 */
import { Router } from 'express';
import { asyncHandler } from '../../middleware/async-handler.js';
import { createEvalSessionController } from './eval.controller.js';

const router = Router();

router.post('/api/eval/session', asyncHandler(createEvalSessionController));

export default router;
