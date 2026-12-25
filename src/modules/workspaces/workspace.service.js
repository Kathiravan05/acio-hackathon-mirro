/**
 * Workspace business logic.
 * @module modules/workspaces/workspace.service
 */
import { pool } from '../../database/pool.js';
import { makeId } from '../../utils/crypto.js';
import { logUserAudit } from '../../utils/logger.js';
import {
  listUserWorkspaces,
  createWorkspaceRecord,
  findWorkspaceMembership,
  renameWorkspaceRecord,
  assignUnassignedBoardsToWorkspace,
  deleteWorkspaceAndMoveBoards,
} from './workspace.model.js';

/**
 * Ensures every user has at least one workspace and backfills older unassigned boards they own.
 * @param {string} userId
 * @returns {Promise<Array<object>>}
 */
export async function ensureDefaultWorkspace(userId) {
  let workspaces = await listUserWorkspaces(userId);
  if (workspaces.length === 0) {
    const wsId = makeId('ws');
    await pool.query(
      'INSERT INTO workspaces (id, name, owner_id) VALUES (?, ?, ?)',
      [wsId, 'Personal', userId],
    );
    await pool.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')",
      [wsId, userId],
    );
    await assignUnassignedBoardsToWorkspace(userId, wsId);
    workspaces = await listUserWorkspaces(userId);
  } else {
    await assignUnassignedBoardsToWorkspace(userId, workspaces[0].id);
  }
  return workspaces;
}

/**
 * Creates a new workspace owned by the user.
 * @param {string} userId
 * @param {string} rawName
 * @returns {Promise<{status: number, body: object}>}
 */
export async function createWorkspace(userId, rawName) {
  const name = String(rawName || '').trim().slice(0, 120);
  if (!name) {
    return { status: 400, body: { error: 'Workspace name is required.' } };
  }

  const wsId = makeId('ws');
  await createWorkspaceRecord(wsId, name, userId);
  await logUserAudit(userId, null, 'workspace.created', `Created workspace "${name}"`);
  return {
    status: 201,
    body: {
      workspace: { id: wsId, name, ownerId: userId, role: 'owner', boardCount: 0 },
    },
  };
}

/**
 * Renames a workspace if the user is its owner.
 * @param {string} userId
 * @param {string} workspaceId
 * @param {string} rawName
 * @returns {Promise<{status: number, body: object}>}
 */
export async function renameWorkspace(userId, workspaceId, rawName) {
  const name = String(rawName || '').trim().slice(0, 120);
  if (!name) {
    return { status: 400, body: { error: 'Workspace name is required.' } };
  }

  const membership = await findWorkspaceMembership(workspaceId, userId);
  if (!membership) {
    return { status: 404, body: { error: 'Workspace not found.' } };
  }
  if (membership.role !== 'owner') {
    return { status: 403, body: { error: 'Only the workspace owner can rename it.' } };
  }

  const oldName = membership.name;
  await renameWorkspaceRecord(workspaceId, name);
  if (oldName !== name) {
    await logUserAudit(
      userId,
      null,
      'workspace.renamed',
      `Renamed workspace from "${oldName}" to "${name}"`,
    );
  }
  return { status: 200, body: { ok: true, workspace: { id: workspaceId, name } } };
}

/**
 * Deletes a workspace after moving its boards to another owned workspace.
 * @param {string} userId
 * @param {string} workspaceId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function deleteWorkspace(userId, workspaceId) {
  const workspaces = await ensureDefaultWorkspace(userId);
  const target = workspaces.find((w) => w.id === workspaceId);
  if (!target) {
    return { status: 404, body: { error: 'Workspace not found.' } };
  }
  if (target.role !== 'owner') {
    return { status: 403, body: { error: 'Only the workspace owner can delete it.' } };
  }
  const ownedOthers = workspaces.filter((w) => w.id !== workspaceId && w.role === 'owner');
  if (ownedOthers.length === 0) {
    return { status: 400, body: { error: 'You must keep at least one workspace.' } };
  }

  const fallbackWorkspaceId = ownedOthers[0].id;
  await deleteWorkspaceAndMoveBoards(workspaceId, fallbackWorkspaceId);
  await logUserAudit(
    userId,
    null,
    'workspace.deleted',
    `Deleted workspace "${target.name}" (boards moved to "${ownedOthers[0].name}")`,
  );
  return { status: 200, body: { ok: true, fallbackWorkspaceId } };
}
