/**
 * Workspace HTTP controllers.
 * @module modules/workspaces/workspace.controller
 */
import {
  ensureDefaultWorkspace,
  createWorkspace,
  renameWorkspace,
  deleteWorkspace,
} from './workspace.service.js';

export async function listWorkspacesController(req, res) {
  const workspaces = await ensureDefaultWorkspace(req.user.id);
  res.json({ workspaces });
}

export async function createWorkspaceController(req, res) {
  const { status, body } = await createWorkspace(req.user.id, req.body?.name);
  res.status(status).json(body);
}

export async function renameWorkspaceController(req, res) {
  const { status, body } = await renameWorkspace(req.user.id, req.params.workspaceId, req.body?.name);
  res.status(status).json(body);
}

export async function deleteWorkspaceController(req, res) {
  const { status, body } = await deleteWorkspace(req.user.id, req.params.workspaceId);
  res.status(status).json(body);
}
