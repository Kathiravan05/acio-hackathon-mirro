/**
 * Evaluation hook HTTP controller.
 * @module modules/eval/eval.controller
 */
import { createEvalSession } from './eval.service.js';

export async function createEvalSessionController(_req, res) {
  const { status, body } = await createEvalSession();
  res.status(status).json(body);
}
