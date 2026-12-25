/**
 * Health check routes.
 * @module modules/health/health.routes
 */
import { Router } from 'express';
import { isEvalHooksEnabled } from '../../config/env.js';

const router = Router();

router.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    evalHooksEnabled: isEvalHooksEnabled(),
  });
});

export default router;
