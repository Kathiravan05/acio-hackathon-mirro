/**
 * Template SQL data-access queries.
 * @module modules/templates/template.model
 */
import { pool } from '../../database/pool.js';

/**
 * Lists all active board templates ordered for display.
 * @returns {Promise<Array<object>>}
 */
export async function listActiveTemplates() {
  const [templates] = await pool.query(
    `SELECT id, name, description, category
     FROM templates
     WHERE is_active = 1
     ORDER BY sort_order ASC, name ASC`,
  );
  return templates;
}

/**
 * Finds an active template by ID including its serialized objects payload.
 * @param {string} templateId
 * @returns {Promise<{name: string, objects_json: string|Array<object>}|null>}
 */
export async function findActiveTemplateById(templateId) {
  const [tplRows] = await pool.query(
    'SELECT name, objects_json FROM templates WHERE id = ? AND is_active = 1',
    [templateId],
  );
  return tplRows[0] || null;
}
