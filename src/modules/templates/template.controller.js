/**
 * Template HTTP controllers.
 * @module modules/templates/template.controller
 */
import { listActiveTemplates } from './template.model.js';

export async function listTemplatesController(_req, res) {
  const templates = await listActiveTemplates();
  res.json({ templates });
}
