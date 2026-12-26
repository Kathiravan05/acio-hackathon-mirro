/**
 * Board business logic.
 * @module modules/boards/board.service
 */
import { ALLOWED_TYPES, DEFAULT_OBJECT_STYLE } from '../../constants/board.constants.js';
import { makeId } from '../../utils/crypto.js';
import {
  parseJsonArray,
  clampCoord,
  clampObjectSize,
  normalizeRotation,
  normalizeFontFamily,
  normalizeTextAlign,
  normalizeTextVAlign,
  clampFontSize,
  normalizeColor,
  normalizeOptionalColor,
  normalizeZIndex,
  toBool,
} from '../../utils/validation.js';
import { formatUntitledBoardName } from '../../utils/format.js';
import { logActivity, logUserAudit } from '../../utils/logger.js';
import { ensureDefaultWorkspace } from '../workspaces/workspace.service.js';
import { defaultRoomManager } from '../realtime/realtime.rooms.js';
import { findWorkspaceMembership } from '../workspaces/workspace.model.js';
import { findActiveTemplateById } from '../templates/template.model.js';
import {
  findBoardWithWorkspace,
  findBoardName,
  createBoardWithObjects,
  updateBoardFields,
  updateBoardBackgroundColor,
  deleteBoardCascade,
} from './board.model.js';

/**
 * Normalizes a raw template object entry using the same size clamping rules as the objects API.
 * @param {object} obj
 * @param {number} fallbackZ
 * @returns {object}
 */
function normalizeTemplateObject(obj, fallbackZ) {
  const type = ALLOWED_TYPES.has(obj.type) ? obj.type : 'sticky';
  const def = DEFAULT_OBJECT_STYLE[type];
  const { w, h } = clampObjectSize(type, obj.w, obj.h);
  return {
    id: makeId('obj'),
    type,
    x: clampCoord(obj.x, 80),
    y: clampCoord(obj.y, 80),
    w,
    h,
    text: String(obj.text || '').slice(0, 5000),
    color: normalizeColor(obj.color, def.color),
    rotation: normalizeRotation(obj.rotation),
    textColor: normalizeColor(obj.textColor, def.textColor),
    fontFamily: normalizeFontFamily(obj.fontFamily),
    fontSize: clampFontSize(obj.fontSize),
    isBold: obj.isBold !== undefined ? toBool(obj.isBold) : def.isBold,
    isItalic: obj.isItalic !== undefined ? toBool(obj.isItalic) : def.isItalic,
    bgColor: normalizeOptionalColor(obj.bgColor),
    flipX: obj.flipX !== undefined ? toBool(obj.flipX) : false,
    flipY: obj.flipY !== undefined ? toBool(obj.flipY) : false,
    textAlign: normalizeTextAlign(obj.textAlign),
    textVAlign: normalizeTextVAlign(obj.textVAlign),
    zIndex: obj.zIndex !== undefined ? normalizeZIndex(obj.zIndex) : fallbackZ,
  };
}

/**
 * Creates a new blank or template-seeded board in an accessible workspace.
 * @param {string} userId
 * @param {object} payload
 * @returns {Promise<{status: number, body: object}>}
 */
export async function createBoard(userId, payload) {
  const rawName = String(payload?.name || '').trim();
  const templateId = payload?.templateId ? String(payload.templateId).trim() : null;
  const requestedWsId = payload?.workspaceId ? String(payload.workspaceId).trim() : null;

  const userWorkspaces = await ensureDefaultWorkspace(userId);
  let workspaceId = userWorkspaces[0].id;
  let workspaceName = userWorkspaces[0].name;

  if (requestedWsId) {
    const match = userWorkspaces.find((w) => w.id === requestedWsId);
    if (!match) {
      return { status: 403, body: { error: 'You do not have access to that workspace.' } };
    }
    workspaceId = match.id;
    workspaceName = match.name;
  }

  let templateObjects = [];
  let defaultName = formatUntitledBoardName();

  if (templateId) {
    const template = await findActiveTemplateById(templateId);
    if (!template) {
      return { status: 404, body: { error: 'Template not found or inactive.' } };
    }
    defaultName = template.name;
    templateObjects = parseJsonArray(template.objects_json);
  }

  const name = (rawName || defaultName).slice(0, 120);
  const boardId = makeId('b');
  let templateZ = 0;
  const normalizedObjects = templateObjects.map((obj) => {
    const fallbackZ = obj.zIndex !== undefined ? 0 : templateZ++;
    return normalizeTemplateObject(obj, fallbackZ);
  });

  await createBoardWithObjects({
    boardId,
    name,
    ownerId: userId,
    workspaceId,
    objects: normalizedObjects,
  });

  await logActivity(
    boardId,
    userId,
    'board.created',
    templateId
      ? `Created board "${name}" from template "${defaultName}"`
      : `Created board "${name}"`,
  );

  return {
    status: 201,
    body: {
      board: {
        id: boardId,
        name,
        workspaceId,
        workspaceName,
        role: 'owner',
        objectCount: templateObjects.length,
      },
    },
  };
}

/**
 * Renames a board and/or moves it to another workspace the user belongs to.
 * @param {string} userId
 * @param {string} boardId
 * @param {object} payload
 * @returns {Promise<{status: number, body: object}>}
 */
export async function updateBoard(userId, boardId, payload) {
  const existing = await findBoardWithWorkspace(boardId);
  if (!existing) {
    return { status: 404, body: { error: 'Board not found.' } };
  }

  const oldName = existing.name;
  const oldWorkspaceName = existing.workspaceName || 'Unassigned';
  let nextName = oldName;
  let nextWorkspaceId = existing.workspaceId;
  let nextWorkspaceName = existing.workspaceName || null;
  const updates = [];
  const values = [];

  if (payload?.name !== undefined) {
    const rawName = String(payload.name ?? '').trim();
    nextName = (rawName || formatUntitledBoardName()).slice(0, 120);
    updates.push('name = ?');
    values.push(nextName);
  }

  if (payload?.workspaceId !== undefined) {
    const requestedWsId = String(payload.workspaceId || '').trim();
    const membership = await findWorkspaceMembership(requestedWsId, userId);
    if (!membership) {
      return { status: 403, body: { error: 'You do not have access to that workspace.' } };
    }
    nextWorkspaceId = requestedWsId;
    nextWorkspaceName = membership.name;
    updates.push('workspace_id = ?');
    values.push(nextWorkspaceId);
  }

  if (updates.length === 0) {
    return { status: 400, body: { error: 'No valid fields to update.' } };
  }

  await updateBoardFields(boardId, updates, values);

  if (oldName !== nextName) {
    await logActivity(boardId, userId, 'board.renamed', `Renamed board from "${oldName}" to "${nextName}"`);
    defaultRoomManager.applyRestMutation(boardId, { metaPatch: { name: nextName } });
  }
  if (existing.workspaceId !== nextWorkspaceId) {
    await logActivity(
      boardId,
      userId,
      'board.moved',
      `Moved board "${nextName}" from "${oldWorkspaceName}" to "${nextWorkspaceName}"`,
    );
  }

  return {
    status: 200,
    body: {
      ok: true,
      board: { id: boardId, name: nextName, workspaceId: nextWorkspaceId, workspaceName: nextWorkspaceName },
    },
  };
}

/**
 * Updates a board's canvas background color after verifying hex format.
 * @param {string} userId
 * @param {string} boardId
 * @param {string} rawBgInput
 * @returns {Promise<{status: number, body: object}>}
 */
export async function updateBoardBackground(userId, boardId, rawBgInput) {
  const rawBg = String(rawBgInput || '').trim();
  if (!/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(rawBg)) {
    return { status: 400, body: { error: 'Invalid bgColor. Must be a hex color like #F8FAFC.' } };
  }
  const bgColor = normalizeColor(rawBg, '#F8FAFC');
  await updateBoardBackgroundColor(boardId, bgColor);
  await logActivity(boardId, userId, 'board.background', `Changed background color to ${bgColor}`);
  defaultRoomManager.applyRestMutation(boardId, { metaPatch: { bgColor } });
  return { status: 200, body: { ok: true, bgColor } };
}

/**
 * Deletes a board and all dependent records, logging the deletion in the user's private audit log.
 * @param {string} userId
 * @param {string} boardId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function deleteBoard(userId, boardId) {
  const boardName = (await findBoardName(boardId)) || boardId;
  await deleteBoardCascade(boardId);
  await logUserAudit(userId, null, 'board.deleted', `Deleted board "${boardName}"`);
  return { status: 200, body: { ok: true } };
}
