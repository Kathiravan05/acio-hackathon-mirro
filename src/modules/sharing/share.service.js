/**
 * Board sharing, membership, and invite-link business logic.
 * @module modules/sharing/share.service
 */
import { ALLOWED_SHARE_ROLES, ROLE_RANK } from '../../constants/board.constants.js';
import { makeToken } from '../../utils/crypto.js';
import { logActivity } from '../../utils/logger.js';
import { defaultRoomManager } from '../realtime/realtime.rooms.js';
import { createAndPushNotification } from '../notifications/notification.service.js';
import {
  listBoardMembers,
  listActiveShareLinks,
  findUserIdByEmail,
  findBoardMemberRole,
  findBoardMemberWithEmail,
  upsertBoardMember,
  upgradeBoardMemberRole,
  deleteBoardMember,
  insertShareLink,
  updateShareLinkRole,
  deleteShareLink,
  findShareLinkPreview,
  findShareLinkForJoin,
} from './share.model.js';

/**
 * Lists board members and (for owners) active invite links.
 * @param {string} boardId
 * @param {string} boardRole
 * @returns {Promise<object>}
 */
export async function getBoardAccess(boardId, boardRole) {
  const members = await listBoardMembers(boardId);
  const shareLinks = boardRole === 'owner' ? await listActiveShareLinks(boardId) : [];
  return { role: boardRole, members, shareLinks };
}

/**
 * Invites an existing registered user to a board or updates their non-owner role.
 * @param {string} boardId
 * @param {string} actorId
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function inviteOrUpdateMember(boardId, actorId, body) {
  const email = String(body?.email || '').trim().toLowerCase();
  const role = String(body?.role || 'viewer').trim().toLowerCase();

  if (!email || !ALLOWED_SHARE_ROLES.has(role)) {
    return { status: 400, body: { error: 'Valid email and role (editor, commenter, or viewer) are required.' } };
  }

  const targetUserId = await findUserIdByEmail(email);
  if (!targetUserId) {
    return {
      status: 404,
      body: { error: 'No registered user found with that email. Ask them to sign up or send a share link.' },
    };
  }

  const existingRole = await findBoardMemberRole(boardId, targetUserId);
  if (existingRole === 'owner') {
    return { status: 400, body: { error: 'Cannot change the board owner role.' } };
  }

  await upsertBoardMember(boardId, targetUserId, role, actorId);
  await logActivity(
    boardId,
    actorId,
    'member.invited',
    existingRole ? `Changed ${email} role to ${role}` : `Invited ${email} as ${role}`,
  );
  defaultRoomManager.notifyAccessChange(boardId, targetUserId, role);

  const members = await listBoardMembers(boardId);
  if (targetUserId !== actorId) {
    const actorName = members.find((m) => m.id === actorId)?.name || 'A collaborator';
    const roleLabel = role.charAt(0).toUpperCase() + role.slice(1);
    await createAndPushNotification({
      userId: targetUserId,
      actorId,
      actorName,
      boardId,
      type: existingRole ? 'role_updated' : 'board_invite',
      title: existingRole
        ? `${actorName} updated your board access to ${roleLabel}`
        : `${actorName} invited you to collaborate (${roleLabel})`,
      body: existingRole
        ? `Your role changed from ${existingRole} to ${role}.`
        : `Open the board from your notifications or Shared with me tab.`,
    }).catch(() => null);
  }
  return { status: 200, body: { members } };
}

/**
 * Removes a non-owner member from a board.
 * @param {string} boardId
 * @param {string} targetUserId
 * @param {string} actorId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function removeBoardMember(boardId, targetUserId, actorId) {
  const existing = await findBoardMemberWithEmail(boardId, targetUserId);
  if (!existing) {
    return { status: 404, body: { error: 'Member not found on this board.' } };
  }
  if (existing.role === 'owner') {
    return { status: 400, body: { error: 'Cannot remove the board owner.' } };
  }

  await deleteBoardMember(boardId, targetUserId);
  await logActivity(boardId, actorId, 'member.removed', `Removed ${existing.email || 'member'} from board`);
  defaultRoomManager.notifyAccessChange(boardId, targetUserId, null);
  if (typeof defaultRoomManager.notifyUser === 'function') {
    defaultRoomManager.notifyUser(targetUserId, {
      type: 'boards:changed',
      boardId,
      reason: 'removed',
    });
  }
  const members = await listBoardMembers(boardId);
  return { status: 200, body: { members } };
}

/**
 * Creates a role-scoped expiring invite link for a board.
 * @param {string} boardId
 * @param {string} actorId
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function createShareLink(boardId, actorId, body) {
  const role = String(body?.role || 'viewer').trim().toLowerCase();
  const rawDays = Number(body?.expiresInDays ?? 14);
  const days = Math.min(90, Math.max(1, Math.round(rawDays || 14)));

  if (!ALLOWED_SHARE_ROLES.has(role)) {
    return { status: 400, body: { error: 'Role must be editor, commenter, or viewer.' } };
  }

  const token = makeToken();
  const expiresAt = Date.now() + days * 24 * 60 * 60 * 1000;

  await insertShareLink(token, boardId, role, actorId, expiresAt);
  await logActivity(boardId, actorId, 'share.created', `Created ${role} invite link (${days}d)`);

  return { status: 201, body: { shareLink: { token, role, expiresAt } } };
}

/**
 * Updates the role assigned to an active invite link.
 * @param {string} boardId
 * @param {string} token
 * @param {string} actorId
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function updateShareLink(boardId, token, actorId, body) {
  const role = String(body?.role || '').trim().toLowerCase();
  if (!ALLOWED_SHARE_ROLES.has(role)) {
    return { status: 400, body: { error: 'Role must be editor, commenter, or viewer.' } };
  }
  const affectedRows = await updateShareLinkRole(boardId, token, role);
  if (affectedRows === 0) {
    return { status: 404, body: { error: 'Share link not found or has expired.' } };
  }
  await logActivity(boardId, actorId, 'share.updated', `Updated invite link role to ${role}`);
  const shareLinks = await listActiveShareLinks(boardId);
  return { status: 200, body: { shareLinks } };
}

/**
 * Revokes an existing invite link.
 * @param {string} boardId
 * @param {string} token
 * @param {string} actorId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function revokeShareLink(boardId, token, actorId) {
  const affectedRows = await deleteShareLink(boardId, token);
  if (affectedRows === 0) {
    return { status: 404, body: { error: 'Share link not found.' } };
  }
  await logActivity(boardId, actorId, 'share.revoked', 'Revoked invite link');
  return { status: 200, body: { ok: true } };
}

/**
 * Returns non-sensitive invite metadata before a user signs in or accepts.
 * @param {string} token
 * @returns {Promise<{status: number, body: object}>}
 */
export async function previewShareLink(token) {
  const link = await findShareLinkPreview(token);
  if (!link || Number(link.expiresAt) < Date.now()) {
    return { status: 404, body: { error: 'This invite link is invalid or has expired.' } };
  }
  return {
    status: 200,
    body: {
      boardName: link.boardName,
      role: link.role,
      expiresAt: link.expiresAt,
      sharedByName: link.sharedByName || null,
    },
  };
}

/**
 * Joins a board via an invite link without downgrading any existing higher role.
 * @param {string} token
 * @param {string} userId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function joinBoardViaShareLink(token, userId) {
  const link = await findShareLinkForJoin(token);
  if (!link || Number(link.expiresAt) < Date.now()) {
    return { status: 404, body: { error: 'This invite link is invalid or has expired.' } };
  }

  const currentRole = await findBoardMemberRole(link.boardId, userId);
  let finalRole = link.role;
  if (currentRole && (ROLE_RANK[currentRole] || 0) >= (ROLE_RANK[link.role] || 0)) {
    finalRole = currentRole;
  } else if (currentRole) {
    await upgradeBoardMemberRole(link.boardId, userId, link.role, link.createdBy || null);
    await logActivity(
      link.boardId,
      userId,
      'member.joined',
      `Upgraded role from ${currentRole} to ${link.role} via invite link`,
    );
    defaultRoomManager.notifyAccessChange(link.boardId, userId, link.role);
  } else {
    await upsertBoardMember(link.boardId, userId, link.role, link.createdBy || null);
    await logActivity(
      link.boardId,
      userId,
      'member.joined',
      `Joined board as ${link.role} via invite link`,
    );
  }

  return { status: 200, body: { boardId: link.boardId, role: finalRole } };
}
