/**
 * Board object HTTP controllers.
 * @module modules/objects/object.controller
 */
import {
  getBoardObjects,
  createBoardObject,
  batchMutateBoardObjects,
  updateBoardObject,
  deleteBoardObject,
} from './object.service.js';

export async function listObjectsController(req, res) {
  const objects = await getBoardObjects(req.params.boardId);
  res.json({ objects });
}

export async function createObjectController(req, res) {
  const { status, body } = await createBoardObject(req.params.boardId, req.user.id, req.body);
  res.status(status).json(body);
}

export async function batchObjectsController(req, res) {
  const { status, body } = await batchMutateBoardObjects(req.params.boardId, req.user.id, req.body);
  res.status(status).json(body);
}

export async function updateObjectController(req, res) {
  const { status, body } = await updateBoardObject(
    req.params.boardId,
    req.params.id,
    req.user.id,
    req.body,
  );
  res.status(status).json(body);
}

export async function deleteObjectController(req, res) {
  const { status, body } = await deleteBoardObject(req.params.boardId, req.params.id, req.user.id);
  res.status(status).json(body);
}
