/**
 * Board HTTP controllers.
 * @module modules/boards/board.controller
 */
import { listUserBoards } from './board.model.js';
import {
  createBoard,
  updateBoard,
  updateBoardBackground,
  deleteBoard,
} from './board.service.js';

export async function listBoardsController(req, res) {
  const boards = await listUserBoards(req.user.id);
  res.json({ boards });
}

export async function createBoardController(req, res) {
  const { status, body } = await createBoard(req.user.id, req.body);
  res.status(status).json(body);
}

export async function updateBoardController(req, res) {
  const { status, body } = await updateBoard(req.user.id, req.params.boardId, req.body);
  res.status(status).json(body);
}

export async function updateBoardBackgroundController(req, res) {
  const { status, body } = await updateBoardBackground(req.user.id, req.params.boardId, req.body?.bgColor);
  res.status(status).json(body);
}

export async function deleteBoardController(req, res) {
  const { status, body } = await deleteBoard(req.user.id, req.params.boardId);
  res.status(status).json(body);
}
