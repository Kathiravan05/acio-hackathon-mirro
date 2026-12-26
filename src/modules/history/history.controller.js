/**
 * HTTP controllers for M4 board version history and snapshot compaction routes.
 * @module modules/history/history.controller
 */
import {
  getBoardVersionHistory,
  createBoardVersion,
  restoreBoardVersion,
  compactBoard,
} from './history.service.js';

export async function listVersionsController(req, res) {
  const result = await getBoardVersionHistory(req.params.boardId);
  res.status(result.status).json(result.body);
}

export async function createVersionController(req, res) {
  const result = await createBoardVersion(req.params.boardId, req.user.id, {
    label: req.body?.label,
    source: 'manual',
  });
  res.status(result.status).json(result.body);
}

export async function restoreVersionController(req, res) {
  const result = await restoreBoardVersion(req.params.boardId, req.params.versionId, req.user.id);
  res.status(result.status).json(result.body);
}

export async function compactBoardController(req, res) {
  const result = await compactBoard(req.params.boardId);
  res.status(result.status).json(result.body);
}
