/**
 * Authentication routes.
 * @module modules/authentication/auth.routes
 */
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../middleware/async-handler.js';
import {
  signupController,
  loginController,
  logoutController,
  meController,
} from './auth.controller.js';

const router = Router();

router.post(['/api/auth/register', '/api/auth/signup'], asyncHandler(signupController));
router.post('/api/auth/login', asyncHandler(loginController));
router.post('/api/auth/logout', requireAuth, asyncHandler(logoutController));
router.get('/api/auth/me', requireAuth, asyncHandler(meController));

export default router;
