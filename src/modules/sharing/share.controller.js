/**
 * Board sharing HTTP controllers.
 * @module modules/sharing/share.controller
 */
import {
  getBoardAccess,
  inviteOrUpdateMember,
  removeBoardMember,
  createShareLink,
  updateShareLink,
  revokeShareLink,
  previewShareLink,
  joinBoardViaShareLink,
} from './share.service.js';

export async function getAccessController(req, res) {
  const payload = await getBoardAccess(req.params.boardId, req.boardRole);
  res.json(payload);
}

export async function inviteMemberController(req, res) {
  const { status, body } = await inviteOrUpdateMember(req.params.boardId, req.user.id, req.body);
  res.status(status).json(body);
}

export async function removeMemberController(req, res) {
  const { status, body } = await removeBoardMember(req.params.boardId, req.params.userId, req.user.id);
  res.status(status).json(body);
}

export async function createShareLinkController(req, res) {
  const { status, body } = await createShareLink(req.params.boardId, req.user.id, req.body);
  res.status(status).json(body);
}

export async function updateShareLinkController(req, res) {
  const { status, body } = await updateShareLink(req.params.boardId, req.params.token, req.user.id, req.body);
  res.status(status).json(body);
}

export async function revokeShareLinkController(req, res) {
  const { status, body } = await revokeShareLink(req.params.boardId, req.params.token, req.user.id);
  res.status(status).json(body);
}

export async function previewShareLinkController(req, res) {
  const { status, body } = await previewShareLink(req.params.token);
  res.status(status).json(body);
}

export async function joinShareLinkController(req, res) {
  const { status, body } = await joinBoardViaShareLink(req.params.token, req.user.id);
  res.status(status).json(body);
}
