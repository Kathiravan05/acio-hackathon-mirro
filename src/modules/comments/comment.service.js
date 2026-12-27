/**
 * Business logic for M5 threaded comments, strict @mention validation,
 * live WebSocket sync, and recipient-scoped notifications.
 * @module modules/comments/comment.service
 */
import { makeId } from '../../utils/crypto.js';
import { logActivity } from '../../utils/logger.js';
import { defaultRoomManager } from '../realtime/realtime.rooms.js';
import { createAndPushNotification } from '../notifications/notification.service.js';
import {
  sanitizeCommentBody,
  sanitizeAnchorCoords,
  resolveMentionsAgainstMembers,
} from './comment.validation.js';
import {
  listBoardComments,
  findCommentById,
  listBoardMembersForMentions,
  boardObjectExists,
  findBoardNameById,
  listThreadParticipantIds,
  insertComment,
  updateCommentBody,
  setCommentResolved,
  deleteCommentById,
} from './comment.model.js';

function broadcastCommentEvent(boardId, payload) {
  if (typeof defaultRoomManager.broadcastBoardEvent === 'function') {
    defaultRoomManager.broadcastBoardEvent(boardId, payload);
  }
}

function buildMentionValidationError({ invalidMentions, selfMentions, ambiguousMentions }) {
  if (invalidMentions.length > 0) {
    const label = invalidMentions.map((t) => `@${t}`).join(', ');
    return {
      status: 400,
      body: {
        error: invalidMentions.length === 1
          ? `User is not part of this board: ${label}`
          : `Users are not part of this board: ${label}`,
        invalidMentions,
      },
    };
  }
  if (selfMentions.length > 0) {
    return {
      status: 400,
      body: {
        error: 'You cannot mention yourself.',
        selfMentions,
      },
    };
  }
  if (ambiguousMentions.length > 0) {
    const label = ambiguousMentions.map((t) => `@${t}`).join(', ');
    return {
      status: 400,
      body: {
        error: `Multiple users share the name ${label}. Please select them using their email address.`,
        ambiguousMentions,
      },
    };
  }
  return null;
}

/**
 * Lists all comments & replies on a board plus current member list for @mention autocomplete.
 * @param {string} boardId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function getBoardComments(boardId) {
  const [comments, members] = await Promise.all([
    listBoardComments(boardId),
    listBoardMembersForMentions(boardId),
  ]);
  return { status: 200, body: { comments, members } };
}

/**
 * Creates a root comment (anchored to an object or canvas x/y) or a thread reply.
 * Rejects any @mention that does not belong to current board_members with HTTP 400.
 *
 * @param {string} boardId
 * @param {{id: string, name?: string, color?: string}} actor
 * @param {object} payload
 * @returns {Promise<{status: number, body: object}>}
 */
export async function createBoardComment(boardId, actor, payload) {
  const bodyCheck = sanitizeCommentBody(payload?.body);
  if (bodyCheck.error) {
    return { status: 400, body: { error: bodyCheck.error } };
  }

  const rawParentId = String(payload?.parentId || '').trim() || null;
  let rootParent = null;
  if (rawParentId) {
    rootParent = await findCommentById(boardId, rawParentId);
    if (!rootParent) {
      return { status: 404, body: { error: 'Parent comment thread not found.' } };
    }
    if (rootParent.parentId) {
      return { status: 400, body: { error: 'Replies must attach to the root comment thread.' } };
    }
  }

  let objectId = rootParent
    ? rootParent.objectId
    : (String(payload?.objectId || '').trim() || null);
  let { anchorX, anchorY } = rootParent
    ? { anchorX: rootParent.anchorX, anchorY: rootParent.anchorY }
    : sanitizeAnchorCoords(payload?.anchorX, payload?.anchorY);

  if (objectId && !rootParent) {
    const exists = await boardObjectExists(boardId, objectId);
    if (!exists) {
      // Allow live CRDT objects that haven't flushed to MySQL yet only if present in room memory
      const liveObjects = typeof defaultRoomManager.getRoomObjectsSnapshot === 'function'
        ? defaultRoomManager.getRoomObjectsSnapshot(boardId)
        : [];
      const inRoom = liveObjects.some((o) => o.id === objectId);
      if (!inRoom) {
        return { status: 404, body: { error: 'Referenced board object not found.' } };
      }
      if (typeof defaultRoomManager.flushRoom === 'function') {
        await defaultRoomManager.flushRoom(boardId).catch(() => null);
      }
      const existsAfterFlush = await boardObjectExists(boardId, objectId);
      if (!existsAfterFlush) {
        return { status: 409, body: { error: 'Object is still syncing. Please retry in a moment.' } };
      }
    }
  }

  const members = await listBoardMembersForMentions(boardId);
  const mentionResult = resolveMentionsAgainstMembers(bodyCheck.value, members, { actorId: actor.id });
  const mentionErr = buildMentionValidationError(mentionResult);
  if (mentionErr) return mentionErr;
  const { validUsers, mentionedAll } = mentionResult;

  const mentions = validUsers.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
  }));

  const commentId = makeId('cmt');
  const now = Date.now();
  await insertComment({
    id: commentId,
    boardId,
    parentId: rawParentId,
    objectId,
    anchorX,
    anchorY,
    body: bodyCheck.value,
    mentions,
    authorId: actor.id,
    now,
  });

  const saved = (await findCommentById(boardId, commentId)) || {
    id: commentId,
    boardId,
    parentId: rawParentId,
    objectId,
    anchorX,
    anchorY,
    body: bodyCheck.value,
    mentions,
    isResolved: false,
    resolvedBy: null,
    resolvedByName: null,
    resolvedAt: null,
    authorId: actor.id,
    authorName: actor.name || 'Collaborator',
    authorColor: actor.color || '#2563EB',
    createdAt: now,
    updatedAt: now,
  };

  broadcastCommentEvent(boardId, {
    type: 'comment:created',
    boardId,
    comment: saved,
  });

  // Best-effort activity log & recipient-only notifications
  const actorLabel = actor.name || 'A collaborator';
  const boardName = await findBoardNameById(boardId).catch(() => 'Board');
  const preview = bodyCheck.value.slice(0, 140);

  const notifiedIds = new Set([actor.id]);
  for (const mentioned of validUsers) {
    if (notifiedIds.has(mentioned.id)) continue;
    notifiedIds.add(mentioned.id);
    await createAndPushNotification({
      userId: mentioned.id,
      actorId: actor.id,
      actorName: actorLabel,
      actorColor: actor.color || '#2563EB',
      boardId,
      boardName,
      commentId: rawParentId || commentId,
      type: 'mention',
      title: mentionedAll
        ? `${actorLabel} mentioned @all in "${boardName}"`
        : `${actorLabel} mentioned you in "${boardName}"`,
      body: preview,
    }).catch(() => null);
  }

  if (rawParentId) {
    const participants = await listThreadParticipantIds(boardId, rawParentId).catch(() => []);
    for (const pid of participants) {
      if (notifiedIds.has(pid)) continue;
      notifiedIds.add(pid);
      await createAndPushNotification({
        userId: pid,
        actorId: actor.id,
        actorName: actorLabel,
        actorColor: actor.color || '#2563EB',
        boardId,
        boardName,
        commentId: rawParentId,
        type: 'comment_reply',
        title: `${actorLabel} replied to a comment in "${boardName}"`,
        body: preview,
      }).catch(() => null);
    }
  }

  await logActivity(
    boardId,
    actor.id,
    rawParentId ? 'comment.replied' : 'comment.created',
    rawParentId ? 'Replied to a comment thread' : (objectId ? 'Commented on an object' : 'Pinned a board comment'),
  );

  return { status: 201, body: { comment: saved } };
}

/**
 * Edits an existing comment (author or board owner only) and re-validates @mentions.
 * @param {string} boardId
 * @param {string} commentId
 * @param {{id: string, name?: string, color?: string}} actor
 * @param {string} role
 * @param {object} payload
 * @returns {Promise<{status: number, body: object}>}
 */
export async function editBoardComment(boardId, commentId, actor, role, payload) {
  const existing = await findCommentById(boardId, commentId);
  if (!existing) {
    return { status: 404, body: { error: 'Comment not found.' } };
  }
  if (existing.authorId !== actor.id && role !== 'owner') {
    return { status: 403, body: { error: 'You can only edit your own comments.' } };
  }

  const bodyCheck = sanitizeCommentBody(payload?.body);
  if (bodyCheck.error) {
    return { status: 400, body: { error: bodyCheck.error } };
  }

  const members = await listBoardMembersForMentions(boardId);
  const mentionResult = resolveMentionsAgainstMembers(bodyCheck.value, members, { actorId: actor.id });
  const mentionErr = buildMentionValidationError(mentionResult);
  if (mentionErr) return mentionErr;
  const { validUsers, mentionedAll } = mentionResult;

  const mentions = validUsers.map((u) => ({ id: u.id, name: u.name, email: u.email }));
  const now = Date.now();
  await updateCommentBody(boardId, commentId, bodyCheck.value, mentions, now);
  const updated = (await findCommentById(boardId, commentId)) || {
    ...existing,
    body: bodyCheck.value,
    mentions,
    updatedAt: now,
  };

  broadcastCommentEvent(boardId, {
    type: 'comment:updated',
    boardId,
    comment: updated,
  });

  // Notify only newly added @mentions
  const prevIds = new Set((existing.mentions || []).map((m) => m.id));
  const boardName = await findBoardNameById(boardId).catch(() => 'Board');
  const actorLabel = actor.name || 'A collaborator';
  for (const mentioned of validUsers) {
    if (mentioned.id === actor.id || prevIds.has(mentioned.id)) continue;
    await createAndPushNotification({
      userId: mentioned.id,
      actorId: actor.id,
      actorName: actorLabel,
      actorColor: actor.color || '#2563EB',
      boardId,
      boardName,
      commentId: existing.parentId || commentId,
      type: 'mention',
      title: mentionedAll
        ? `${actorLabel} mentioned @all in "${boardName}"`
        : `${actorLabel} mentioned you in "${boardName}"`,
      body: bodyCheck.value.slice(0, 140),
    }).catch(() => null);
  }

  return { status: 200, body: { comment: updated } };
}

/**
 * Resolves or reopens a root comment thread (commenter+).
 * @param {string} boardId
 * @param {string} commentId
 * @param {{id: string, name?: string}} actor
 * @param {boolean} resolved
 * @returns {Promise<{status: number, body: object}>}
 */
export async function resolveBoardComment(boardId, commentId, actor, resolved) {
  const existing = await findCommentById(boardId, commentId);
  if (!existing) {
    return { status: 404, body: { error: 'Comment not found.' } };
  }
  if (existing.parentId) {
    return { status: 400, body: { error: 'Only root comment threads can be resolved.' } };
  }
  const flag = Boolean(resolved);
  const now = Date.now();
  await setCommentResolved(boardId, commentId, flag, actor.id, now);

  const updated = (await findCommentById(boardId, commentId)) || {
    ...existing,
    isResolved: flag,
    resolvedBy: flag ? actor.id : null,
    resolvedByName: flag ? (actor.name || 'Collaborator') : null,
    resolvedAt: flag ? now : null,
    updatedAt: now,
  };

  broadcastCommentEvent(boardId, {
    type: 'comment:resolved',
    boardId,
    comment: updated,
  });

  await logActivity(
    boardId,
    actor.id,
    flag ? 'comment.resolved' : 'comment.reopened',
    flag ? 'Resolved a comment thread' : 'Reopened a comment thread',
  );

  return { status: 200, body: { comment: updated } };
}

/**
 * Deletes a comment or thread (author or board owner only).
 * @param {string} boardId
 * @param {string} commentId
 * @param {{id: string}} actor
 * @param {string} role
 * @returns {Promise<{status: number, body: object}>}
 */
export async function deleteBoardComment(boardId, commentId, actor, role) {
  const existing = await findCommentById(boardId, commentId);
  if (!existing) {
    return { status: 404, body: { error: 'Comment not found.' } };
  }
  if (existing.authorId !== actor.id && role !== 'owner') {
    return { status: 403, body: { error: 'You can only delete your own comments.' } };
  }
  await deleteCommentById(boardId, commentId);

  broadcastCommentEvent(boardId, {
    type: 'comment:deleted',
    boardId,
    commentId,
    parentId: existing.parentId,
  });

  await logActivity(boardId, actor.id, 'comment.deleted', 'Deleted a comment');
  return { status: 200, body: { ok: true, commentId, parentId: existing.parentId } };
}
