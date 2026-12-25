/**
 * Board activity and private user audit log controllers.
 * @module modules/logs/log.controller
 */
import { listBoardActivityLogs, listUserAuditLogs } from './log.model.js';

function parseLogLimit(rawValue) {
  const rawLimit = Number(rawValue ?? 50);
  return Math.min(200, Math.max(1, Math.round(rawLimit || 50)));
}

export async function listBoardLogsController(req, res) {
  const logs = await listBoardActivityLogs(req.params.boardId, parseLogLimit(req.query?.limit));
  res.json({ logs });
}

export async function listAuditLogsController(req, res) {
  const logs = await listUserAuditLogs(req.user.id, parseLogLimit(req.query?.limit));
  res.json({ logs });
}
