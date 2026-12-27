/**
 * Board object business logic and transactional batch operations.
 * @module modules/objects/object.service
 */
import { pool } from '../../database/pool.js';
import {
  ALLOWED_TYPES,
  ALLOWED_FONTS,
  ALLOWED_TEXT_ALIGNS,
  ALLOWED_TEXT_VALIGNS,
  DEFAULT_OBJECT_STYLE,
} from '../../constants/board.constants.js';
import { makeId } from '../../utils/crypto.js';
import {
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
import { shortSnippet } from '../../utils/format.js';
import { logActivity } from '../../utils/logger.js';
import { touchBoardUpdatedAt } from '../boards/board.model.js';
import { defaultRoomManager } from '../realtime/realtime.rooms.js';
import { validateObjectStyleFields, validateBatchPayload } from './object.validation.js';
import {
  listBoardObjects,
  findBoardObject,
  findBoardObjectSummary,
  getMaxBoardZIndex,
  insertBoardObject,
  updateBoardObjectFields,
  deleteBoardObjectRecord,
} from './object.model.js';

/**
 * Formats a raw database row into a normalized API board object.
 * @param {object} row
 * @returns {object}
 */
function normalizeObjectRow(row) {
  return {
    ...row,
    rotation: normalizeRotation(row.rotation),
    fontSize: Number(row.fontSize || 0),
    isBold: toBool(row.isBold),
    isItalic: toBool(row.isItalic),
    bgColor: row.bgColor || '',
    flipX: toBool(row.flipX),
    flipY: toBool(row.flipY),
    textAlign: normalizeTextAlign(row.textAlign),
    textVAlign: normalizeTextVAlign(row.textVAlign),
    zIndex: normalizeZIndex(row.zIndex),
  };
}

/**
 * Builds parameterized SQL update fragments for a validated single-object patch.
 * @param {object} cur
 * @param {object} body
 * @returns {{fields: string[], values: Array<unknown>, nextObj: object}}
 */
function buildSingleObjectPatch(cur, body) {
  const nextType = body?.type !== undefined ? body.type : cur.type;
  const fields = [];
  const values = [];
  const nextObj = { ...cur, type: nextType };

  if (body?.x !== undefined) {
    nextObj.x = clampCoord(body.x, 0);
    fields.push('x = ?');
    values.push(nextObj.x);
  }
  if (body?.y !== undefined) {
    nextObj.y = clampCoord(body.y, 0);
    fields.push('y = ?');
    values.push(nextObj.y);
  }
  if (body?.w !== undefined || body?.h !== undefined) {
    const sized = clampObjectSize(
      nextType,
      body?.w !== undefined ? body.w : cur.w,
      body?.h !== undefined ? body.h : cur.h,
    );
    nextObj.w = sized.w;
    nextObj.h = sized.h;
    fields.push('w = ?', 'h = ?');
    values.push(sized.w, sized.h);
  }
  if (body?.text !== undefined) {
    nextObj.text = String(body.text).slice(0, 5000);
    fields.push('text = ?');
    values.push(nextObj.text);
  }
  if (body?.color !== undefined) {
    nextObj.color = normalizeColor(body.color, cur.color);
    fields.push('color = ?');
    values.push(nextObj.color);
  }
  if (body?.rotation !== undefined) {
    nextObj.rotation = nextType === 'connector' ? 0 : normalizeRotation(body.rotation);
    fields.push('rotation = ?');
    values.push(nextObj.rotation);
  }
  if (body?.textColor !== undefined) {
    nextObj.textColor = normalizeColor(body.textColor, cur.textColor || '#0F172A');
    fields.push('text_color = ?');
    values.push(nextObj.textColor);
  }
  if (body?.fontFamily !== undefined) {
    nextObj.fontFamily = normalizeFontFamily(body.fontFamily);
    fields.push('font_family = ?');
    values.push(nextObj.fontFamily);
  }
  if (body?.fontSize !== undefined) {
    nextObj.fontSize = clampFontSize(body.fontSize);
    fields.push('font_size = ?');
    values.push(nextObj.fontSize);
  }
  if (body?.isBold !== undefined) {
    nextObj.isBold = toBool(body.isBold);
    fields.push('is_bold = ?');
    values.push(nextObj.isBold ? 1 : 0);
  }
  if (body?.isItalic !== undefined) {
    nextObj.isItalic = toBool(body.isItalic);
    fields.push('is_italic = ?');
    values.push(nextObj.isItalic ? 1 : 0);
  }
  if (body?.bgColor !== undefined) {
    nextObj.bgColor = normalizeOptionalColor(body.bgColor);
    fields.push('bg_color = ?');
    values.push(nextObj.bgColor);
  }
  if (body?.flipX !== undefined) {
    nextObj.flipX = toBool(body.flipX);
    fields.push('flip_x = ?');
    values.push(nextObj.flipX ? 1 : 0);
  }
  if (body?.flipY !== undefined) {
    nextObj.flipY = toBool(body.flipY);
    fields.push('flip_y = ?');
    values.push(nextObj.flipY ? 1 : 0);
  }
  if (body?.textAlign !== undefined) {
    nextObj.textAlign = normalizeTextAlign(body.textAlign);
    fields.push('text_align = ?');
    values.push(nextObj.textAlign);
  }
  if (body?.textVAlign !== undefined) {
    nextObj.textVAlign = normalizeTextVAlign(body.textVAlign);
    fields.push('text_valign = ?');
    values.push(nextObj.textVAlign);
  }
  if (body?.zIndex !== undefined) {
    nextObj.zIndex = normalizeZIndex(body.zIndex);
    fields.push('z_index = ?');
    values.push(nextObj.zIndex);
  }
  if (body?.type !== undefined) {
    fields.push('type = ?');
    values.push(nextType);
  }

  return { fields, values, nextObj };
}

/**
 * Fetches all normalized objects for a board.
 * @param {string} boardId
 * @returns {Promise<Array<object>>}
 */
export async function getBoardObjects(boardId) {
  const rows = await listBoardObjects(boardId);
  return rows.map(normalizeObjectRow);
}

/**
 * Validates, creates, and logs a new board object.
 * @param {string} boardId
 * @param {string} userId
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function createBoardObject(boardId, userId, body) {
  const styleError = validateObjectStyleFields(body);
  if (styleError) {
    return { status: 400, body: { error: styleError } };
  }

  const type = body?.type || 'sticky';
  const def = DEFAULT_OBJECT_STYLE[type];
  const x = clampCoord(body?.x, 80);
  const y = clampCoord(body?.y, 80);
  const { w, h } = clampObjectSize(type, body?.w, body?.h);
  const text = String(body?.text ?? def.text).slice(0, 5000);
  const color = normalizeColor(body?.color, def.color);
  const rotation = type === 'connector' ? 0 : normalizeRotation(body?.rotation);
  const textColor = normalizeColor(body?.textColor, def.textColor);
  const fontFamily = normalizeFontFamily(body?.fontFamily ?? def.fontFamily);
  const fontSize = clampFontSize(body?.fontSize ?? def.fontSize);
  const isBold = body?.isBold !== undefined ? toBool(body.isBold) : def.isBold;
  const isItalic = body?.isItalic !== undefined ? toBool(body.isItalic) : def.isItalic;
  const bgColor = normalizeOptionalColor(body?.bgColor);
  const flipX = body?.flipX !== undefined ? toBool(body.flipX) : false;
  const flipY = body?.flipY !== undefined ? toBool(body.flipY) : false;
  const textAlign = normalizeTextAlign(body?.textAlign);
  const textVAlign = normalizeTextVAlign(body?.textVAlign);
  const zIndex = body?.zIndex !== undefined
    ? normalizeZIndex(body.zIndex)
    : normalizeZIndex((await getMaxBoardZIndex(boardId)) + 1);

  const id = makeId('obj');
  const object = {
    id,
    boardId,
    type,
    x,
    y,
    w,
    h,
    text,
    color,
    rotation,
    textColor,
    fontFamily,
    fontSize,
    isBold,
    isItalic,
    bgColor,
    flipX,
    flipY,
    textAlign,
    textVAlign,
    zIndex,
  };

  await insertBoardObject(object);

  const snippet = shortSnippet(text);
  const label = type === 'sticky' ? 'sticky note' : type === 'halfcircle' ? 'half circle' : type;
  await Promise.all([
    touchBoardUpdatedAt(boardId),
    logActivity(
      boardId,
      userId,
      'object.added',
      snippet ? `Added ${label} "${snippet}"` : `Added ${label}`,
    ),
  ]);
  defaultRoomManager.applyRestMutation(boardId, { upsertObjects: [object] });

  return { status: 201, body: { id, object } };
}

/**
 * Executes batch updates and deletions for a board inside a single MySQL transaction.
 * @param {string} boardId
 * @param {string} userId
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function batchMutateBoardObjects(boardId, userId, body) {
  const validated = validateBatchPayload(body);
  if (validated.error) {
    return { status: 400, body: { error: validated.error } };
  }

  const { creates = [], updates, deleteIds } = validated;
  let created = 0;
  let updated = 0;
  let deleted = 0;
  const createdObjects = [];
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    if (creates.length > 0) {
      let baseZ = await getMaxBoardZIndex(boardId, conn);
      const idRe = /^[A-Za-z0-9_-]{3,64}$/;
      const rows = [];
      for (const raw of creates) {
        const type = raw?.type && ALLOWED_TYPES.has(raw.type) ? raw.type : 'sticky';
        const def = DEFAULT_OBJECT_STYLE[type];
        const rawId = typeof raw?.id === 'string' ? raw.id.trim() : '';
        const id = rawId && idRe.test(rawId) ? rawId : makeId('obj');
        const { w, h } = clampObjectSize(type, raw?.w, raw?.h);
        const zIndex = raw?.zIndex !== undefined
          ? normalizeZIndex(raw.zIndex)
          : normalizeZIndex(++baseZ);
        const obj = {
          id,
          boardId,
          type,
          x: clampCoord(raw?.x, 80),
          y: clampCoord(raw?.y, 80),
          w,
          h,
          text: String(raw?.text ?? def.text).slice(0, 5000),
          color: normalizeColor(raw?.color, def.color),
          rotation: type === 'connector' ? 0 : normalizeRotation(raw?.rotation),
          textColor: normalizeColor(raw?.textColor, def.textColor),
          fontFamily: normalizeFontFamily(raw?.fontFamily ?? def.fontFamily),
          fontSize: clampFontSize(raw?.fontSize ?? def.fontSize),
          isBold: raw?.isBold !== undefined ? toBool(raw.isBold) : def.isBold,
          isItalic: raw?.isItalic !== undefined ? toBool(raw.isItalic) : def.isItalic,
          bgColor: normalizeOptionalColor(raw?.bgColor),
          flipX: raw?.flipX !== undefined ? toBool(raw.flipX) : false,
          flipY: raw?.flipY !== undefined ? toBool(raw.flipY) : false,
          textAlign: normalizeTextAlign(raw?.textAlign),
          textVAlign: normalizeTextVAlign(raw?.textVAlign),
          zIndex,
        };
        createdObjects.push(obj);
        rows.push([
          obj.id,
          obj.boardId,
          obj.type,
          obj.x,
          obj.y,
          obj.w,
          obj.h,
          obj.text,
          obj.color,
          obj.rotation,
          obj.textColor,
          obj.fontFamily,
          obj.fontSize,
          obj.isBold ? 1 : 0,
          obj.isItalic ? 1 : 0,
          obj.bgColor,
          obj.flipX ? 1 : 0,
          obj.flipY ? 1 : 0,
          obj.textAlign,
          obj.textVAlign,
          obj.zIndex,
        ]);
      }

      const candidateIds = createdObjects.map((o) => o.id);
      const inClause = candidateIds.map(() => '?').join(', ');
      const [existingRows] = await conn.query(
        `SELECT id, board_id AS boardId FROM board_objects WHERE id IN (${inClause})`,
        candidateIds,
      );
      const foreign = existingRows.find((r) => r.boardId !== boardId);
      if (foreign) {
        await conn.rollback();
        return {
          status: 409,
          body: { error: `Object ID "${foreign.id}" already belongs to another board.` },
        };
      }
      const existingSameBoard = new Set(existingRows.map((r) => r.id));
      const newRows = [];
      const newObjects = [];
      for (let i = 0; i < createdObjects.length; i += 1) {
        if (existingSameBoard.has(createdObjects[i].id)) continue;
        newObjects.push(createdObjects[i]);
        newRows.push(rows[i]);
      }

      if (newRows.length > 0) {
        const placeholders = newRows
          .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .join(', ');
        await conn.query(
          `INSERT INTO board_objects (
             id, board_id, type, x, y, w, h, text, color, rotation,
             text_color, font_family, font_size, is_bold, is_italic, bg_color,
             flip_x, flip_y, text_align, text_valign, z_index
           ) VALUES ${placeholders}`,
          newRows.flat(),
        );
      }
      createdObjects.length = 0;
      createdObjects.push(...newObjects);
      created = newObjects.length;
    }

    for (const item of updates) {
      const objId = String(item?.id || '').trim();
      if (!objId) continue;

      const [curRows] = await conn.query(
        'SELECT type, w, h FROM board_objects WHERE id = ? AND board_id = ?',
        [objId, boardId],
      );
      if (curRows.length === 0) continue;

      const nextType = item.type !== undefined && ALLOWED_TYPES.has(item.type)
        ? item.type
        : curRows[0].type;

      const fields = [];
      const values = [];
      if (item.x !== undefined) {
        fields.push('x = ?');
        values.push(clampCoord(item.x, 0));
      }
      if (item.y !== undefined) {
        fields.push('y = ?');
        values.push(clampCoord(item.y, 0));
      }
      if (item.w !== undefined || item.h !== undefined) {
        const sized = clampObjectSize(
          nextType,
          item.w !== undefined ? item.w : curRows[0].w,
          item.h !== undefined ? item.h : curRows[0].h,
        );
        fields.push('w = ?', 'h = ?');
        values.push(sized.w, sized.h);
      }
      if (item.text !== undefined) {
        fields.push('text = ?');
        values.push(String(item.text).slice(0, 5000));
      }
      if (item.color !== undefined) {
        fields.push('color = ?');
        values.push(normalizeColor(item.color, '#FEF08A'));
      }
      if (item.rotation !== undefined) {
        fields.push('rotation = ?');
        values.push(nextType === 'connector' ? 0 : normalizeRotation(item.rotation));
      }
      if (item.textColor !== undefined) {
        fields.push('text_color = ?');
        values.push(normalizeColor(item.textColor, '#0F172A'));
      }
      if (item.fontFamily !== undefined && ALLOWED_FONTS.has(String(item.fontFamily).trim().toLowerCase())) {
        fields.push('font_family = ?');
        values.push(normalizeFontFamily(item.fontFamily));
      }
      if (item.fontSize !== undefined) {
        fields.push('font_size = ?');
        values.push(clampFontSize(item.fontSize));
      }
      if (item.isBold !== undefined) {
        fields.push('is_bold = ?');
        values.push(toBool(item.isBold) ? 1 : 0);
      }
      if (item.isItalic !== undefined) {
        fields.push('is_italic = ?');
        values.push(toBool(item.isItalic) ? 1 : 0);
      }
      if (item.bgColor !== undefined) {
        fields.push('bg_color = ?');
        values.push(normalizeOptionalColor(item.bgColor));
      }
      if (item.flipX !== undefined) {
        fields.push('flip_x = ?');
        values.push(toBool(item.flipX) ? 1 : 0);
      }
      if (item.flipY !== undefined) {
        fields.push('flip_y = ?');
        values.push(toBool(item.flipY) ? 1 : 0);
      }
      if (
        item.textAlign !== undefined &&
        (item.textAlign === '' || ALLOWED_TEXT_ALIGNS.has(String(item.textAlign).trim().toLowerCase()))
      ) {
        fields.push('text_align = ?');
        values.push(normalizeTextAlign(item.textAlign));
      }
      if (
        item.textVAlign !== undefined &&
        (item.textVAlign === '' || ALLOWED_TEXT_VALIGNS.has(String(item.textVAlign).trim().toLowerCase()))
      ) {
        fields.push('text_valign = ?');
        values.push(normalizeTextVAlign(item.textVAlign));
      }
      if (item.zIndex !== undefined) {
        fields.push('z_index = ?');
        values.push(normalizeZIndex(item.zIndex));
      }
      if (item.type !== undefined && ALLOWED_TYPES.has(item.type)) {
        fields.push('type = ?');
        values.push(item.type);
      }
      if (fields.length === 0) continue;

      values.push(objId, boardId);
      const [uRes] = await conn.query(
        `UPDATE board_objects SET ${fields.join(', ')} WHERE id = ? AND board_id = ?`,
        values,
      );
      updated += uRes.affectedRows;
    }

    if (deleteIds.length > 0) {
      const placeholders = deleteIds.map(() => '?').join(', ');
      const [dRes] = await conn.query(
        `DELETE FROM board_objects WHERE board_id = ? AND id IN (${placeholders})`,
        [boardId, ...deleteIds],
      );
      deleted = dRes.affectedRows;
    }

    await conn.query('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [boardId]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  const parts = [];
  if (created > 0) parts.push(`created ${created}`);
  if (updated > 0) parts.push(`updated ${updated}`);
  if (deleted > 0) parts.push(`deleted ${deleted}`);
  if (parts.length > 0) {
    await logActivity(boardId, userId, 'object.updated', `Batch ${parts.join(', ')} objects`);
  }

  if (created > 0 || updated > 0 || deleted > 0) {
    const upsertObjects = [...createdObjects];
    if (updated > 0) {
      const updatedIds = [...new Set(updates.map((u) => String(u?.id || '').trim()).filter(Boolean))];
      if (updatedIds.length > 0) {
        const placeholders = updatedIds.map(() => '?').join(', ');
        const [rows] = await pool.query(
          `SELECT id, board_id AS boardId, type, x, y, w, h, text, color, rotation,
                  text_color AS textColor, font_family AS fontFamily, font_size AS fontSize,
                  is_bold AS isBold, is_italic AS isItalic, bg_color AS bgColor,
                  flip_x AS flipX, flip_y AS flipY, text_align AS textAlign,
                  text_valign AS textVAlign, z_index AS zIndex
           FROM board_objects
           WHERE board_id = ? AND id IN (${placeholders})`,
          [boardId, ...updatedIds],
        );
        for (const row of rows) {
          upsertObjects.push(normalizeObjectRow(row));
        }
      }
    }
    defaultRoomManager.applyRestMutation(boardId, { upsertObjects, deleteIds });
  }

  return { status: 200, body: { ok: true, created, updated, deleted } };
}

/**
 * Updates a single board object and logs a descriptive summary of changed fields.
 * @param {string} boardId
 * @param {string} objectId
 * @param {string} userId
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function updateBoardObject(boardId, objectId, userId, body) {
  const styleError = validateObjectStyleFields(body);
  if (styleError) {
    return { status: 400, body: { error: styleError } };
  }

  const row = await findBoardObject(boardId, objectId);
  if (!row) {
    return { status: 404, body: { error: 'Object not found.' } };
  }

  const cur = normalizeObjectRow(row);
  const { fields, values, nextObj } = buildSingleObjectPatch(cur, body);
  if (fields.length === 0) {
    return { status: 400, body: { error: 'No valid fields to update.' } };
  }

  await updateBoardObjectFields(boardId, objectId, fields, values);

  const changes = [];
  if (body?.text !== undefined) {
    const snippet = shortSnippet(body.text);
    changes.push(snippet ? `edited text to "${snippet}"` : 'cleared text');
  }
  if (body?.color !== undefined) changes.push('changed color');
  if (body?.textColor !== undefined) changes.push('changed text color');
  if (body?.fontFamily !== undefined || body?.fontSize !== undefined) changes.push('changed font');
  if (body?.rotation !== undefined) changes.push(`rotated to ${nextObj.rotation}°`);
  if (body?.w !== undefined || body?.h !== undefined) changes.push('resized');
  if (body?.x !== undefined || body?.y !== undefined) changes.push('moved');
  if (body?.zIndex !== undefined) changes.push('reordered layer');
  if (body?.type !== undefined) changes.push(`changed type to ${nextObj.type}`);
  const label = nextObj.type === 'sticky' ? 'note' : nextObj.type === 'halfcircle' ? 'half circle' : nextObj.type;
  const detail = changes.length > 0
    ? `Updated ${label}: ${changes.join(', ')}`
    : 'Updated board object';
  await Promise.all([
    touchBoardUpdatedAt(boardId),
    logActivity(boardId, userId, 'object.updated', detail),
  ]);
  defaultRoomManager.applyRestMutation(boardId, { upsertObjects: [nextObj] });

  return { status: 200, body: { ok: true, object: nextObj } };
}

/**
 * Deletes a single board object and records the event in board activity logs.
 * @param {string} boardId
 * @param {string} objectId
 * @param {string} userId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function deleteBoardObject(boardId, objectId, userId) {
  const existing = await findBoardObjectSummary(boardId, objectId);
  if (!existing) {
    return { status: 404, body: { error: 'Object not found.' } };
  }

  await deleteBoardObjectRecord(boardId, objectId);

  const label = existing.type === 'sticky' ? 'sticky note' : existing.type;
  const snippet = shortSnippet(existing.text);
  await Promise.all([
    touchBoardUpdatedAt(boardId),
    logActivity(
      boardId,
      userId,
      'object.deleted',
      snippet ? `Deleted ${label} "${snippet}"` : `Deleted ${label}`,
    ),
  ]);
  defaultRoomManager.applyRestMutation(boardId, { deleteIds: [objectId] });

  return { status: 200, body: { ok: true } };
}
