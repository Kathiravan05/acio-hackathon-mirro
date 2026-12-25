/**
 * Template routes.
 * @module modules/templates/template.routes
 */
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import { listTemplatesController } from './template.controller.js';

const router = Router();

router.get('/api/templates', requireAuth, asyncHandler(listTemplatesController));

export default router;
