/**
 * Yjs CRDT <-> MySQL persistence and object sanitization bridge.
 * Converts between Y.Doc nested maps and Mirro's normalized board_objects / boards SQL schema.
 * @module modules/realtime/realtime.sync
 */
import * as Y from 'yjs';
import { pool } from '../../database/pool.js';
import { ALLOWED_TYPES, DEFAULT_OBJECT_STYLE } from '../../constants/board.constants.js';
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
import { listBoardObjects } from '../objects/object.model.js';
import { decodeSnapshotBlob, listUpdatesAfterSeq } from '../history/history.model.js';

const OBJECT_FIELDS = [
  'id',
  'boardId',
  'type',
  'x',
  'y',
  'w',
  'h',
  'text',
  'color',
  'rotation',
  'textColor',
  'fontFamily',
  'fontSize',
  'isBold',
  'isItalic',
  'bgColor',
  'flipX',
  'flipY',
  'textAlign',
  'textVAlign',
  'zIndex',
];

const SPARSIFIABLE_FIELDS = new Set([
  'rotation',
  'textColor',
  'fontFamily',
  'fontSize',
  'isBold',
  'isItalic',
  'bgColor',
  'flipX',
  'flipY',
  'textAlign',
  'textVAlign',
  'zIndex',
]);

/**
 * Sanitizes an untrusted plain object from a CRDT Y.Map or DB row into a safe Mirro board object.
 * Returns null if id or object type is invalid.
 *
 * @param {string} boardId
 * @param {string} objId
 * @param {object} raw
 * @returns {object|null}
 */
export function sanitizeCrdtObject(boardId, objId, raw) {
  const id = String(objId || raw?.id || '').trim();
  const type = String(raw?.type || '').trim();
  if (!id || id.length > 64 || !ALLOWED_TYPES.has(type)) {
    return null;
  }
  const def = DEFAULT_OBJECT_STYLE[type];
  const { w, h } = clampObjectSize(type, raw?.w ?? def.w, raw?.h ?? def.h);
  return {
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
    flipX: toBool(raw?.flipX),
    flipY: toBool(raw?.flipY),
    textAlign: normalizeTextAlign(raw?.textAlign),
    textVAlign: normalizeTextVAlign(raw?.textVAlign),
    zIndex: normalizeZIndex(raw?.zIndex),
  };
}

/**
 * Writes normalized object fields into a Y.Map sparsely and only when values change.
 * Defaulted style/layer fields and redundant id/boardId keys are omitted on initial creation
 * (sanitizeCrdtObject / normalizeClientObject restore all defaults on read).
 *
 * @param {Y.Map<unknown>} objMap
 * @param {object} cleanObj
 */
export function writeObjectToYMap(objMap, cleanObj) {
  const def = DEFAULT_OBJECT_STYLE[cleanObj.type];
  for (const key of OBJECT_FIELDS) {
    const val = cleanObj[key];
    if (!objMap.has(key)) {
      if (key === 'id' || key === 'boardId') continue;
      if (def && SPARSIFIABLE_FIELDS.has(key) && val === def[key]) continue;
    }
    if (objMap.get(key) !== val) {
      objMap.set(key, val);
    }
  }
}

/**
 * Reads a sanitized plain board object out of a nested Y.Map (or returns null if invalid/incomplete).
 *
 * @param {string} boardId
 * @param {string} objId
 * @param {unknown} entry
 * @returns {object|null}
 */
export function yEntryToPlainObject(boardId, objId, entry) {
  if (!entry) return null;
  const raw = entry instanceof Y.Map ? entry.toJSON() : entry;
  return sanitizeCrdtObject(boardId, objId, raw);
}

/**
 * Reads initial board metadata and objects into a fresh Y.Doc.
 * Fast-path (M4): restores from compacted board_snapshots + incremental board_updates > seqNum.
 * Fallback: hydrates from normalized board_objects rows when no snapshot exists or schema is legacy.
 *
 * @param {string} boardId
 * @param {Y.Doc} ydoc
 * @returns {Promise<{name: string, bgColor: string, seqNum: number, fromSnapshot: boolean}>}
 */
export async function seedRoomDocFromDb(boardId, ydoc) {
  // Single round-trip fetches board metadata, latest snapshot, and whether incremental updates exist
  let boardSnapRows;
  try {
    const [rows] = await pool.query(
      `SELECT b.name AS boardName, b.bg_color AS bgColor,
              s.seq_num AS snapSeqNum, s.state_blob AS stateBlob,
              EXISTS(
                SELECT 1 FROM board_updates u
                WHERE u.board_id = b.id AND u.seq_num > COALESCE(s.seq_num, 0)
              ) AS hasUpdates
       FROM boards b
       LEFT JOIN board_snapshots s ON s.board_id = b.id
       WHERE b.id = ?`,
      [boardId],
    );
    boardSnapRows = rows;
  } catch {
    const [fallbackRows] = await pool.query(
      'SELECT name AS boardName, bg_color AS bgColor FROM boards WHERE id = ?',
      [boardId],
    );
    boardSnapRows = fallbackRows;
  }

  const row = boardSnapRows?.[0] || null;
  const boardRow = row ? { name: row.boardName, bgColor: row.bgColor } : null;
  const snapSeqNum = Number(row?.snapSeqNum || 0);
  const rawBlob = row?.stateBlob ? Buffer.from(row.stateBlob) : null;

  if (rawBlob && rawBlob.length > 0) {
    const updates = row?.hasUpdates
      ? await listUpdatesAfterSeq(boardId, snapSeqNum).catch(() => [])
      : [];
    try {
      const snapshotBytes = decodeSnapshotBlob(rawBlob);
      if (updates.length === 0) {
        // Fast path: apply snapshot directly once and reuse its bytes as cached sync state
        Y.applyUpdate(ydoc, new Uint8Array(snapshotBytes), { source: 'db-seed' });
        const hasMissingClockDeps = Boolean(
          ydoc.store?.pendingStructs?.missing?.size > 0
          || ydoc.store?.pendingDs,
        );
        if (hasMissingClockDeps) {
          throw new Error('Snapshot has missing Yjs clock dependencies');
        }

        const metaMap = ydoc.getMap('meta');
        const boardName = boardRow ? String(boardRow.name || '') : String(metaMap.get('name') || '');
        const boardBgColor = normalizeColor(
          boardRow ? boardRow.bgColor : metaMap.get('bgColor'),
          '#F8FAFC',
        );
        let metaChanged = false;
        if (metaMap.get('name') !== boardName || metaMap.get('bgColor') !== boardBgColor) {
          metaChanged = true;
          ydoc.transact(() => {
            metaMap.set('name', boardName);
            metaMap.set('bgColor', boardBgColor);
          }, { source: 'db-seed' });
        }

        return {
          name: boardName,
          bgColor: boardBgColor,
          seqNum: snapSeqNum,
          fromSnapshot: true,
          encodedState: metaChanged ? null : snapshotBytes,
        };
      }

      const tempDoc = new Y.Doc();
      try {
        Y.applyUpdate(tempDoc, new Uint8Array(snapshotBytes));
        let maxSeq = snapSeqNum;
        const validBlobs = [];
        for (const u of updates) {
          if (u.updateBlob && u.updateBlob.length > 0) {
            validBlobs.push(new Uint8Array(u.updateBlob));
            if (u.seqNum > maxSeq) maxSeq = u.seqNum;
          }
        }
        if (validBlobs.length > 0) {
          Y.applyUpdate(tempDoc, Y.mergeUpdates(validBlobs));
        }

        // If any incremental delta depends on clock ticks missing from the snapshot,
        // fall back to normalized board_objects rows so no saved object is ever hidden.
        const hasMissingClockDeps = Boolean(
          tempDoc.store?.pendingStructs?.missing?.size > 0
          || tempDoc.store?.pendingDs,
        );
        if (hasMissingClockDeps) {
          throw new Error('Snapshot update log has missing Yjs clock dependencies');
        }

        const fullState = Y.encodeStateAsUpdate(tempDoc);
        Y.applyUpdate(ydoc, fullState, { source: 'db-seed' });

        const metaMap = ydoc.getMap('meta');
        const boardName = boardRow ? String(boardRow.name || '') : String(metaMap.get('name') || '');
        const boardBgColor = normalizeColor(
          boardRow ? boardRow.bgColor : metaMap.get('bgColor'),
          '#F8FAFC',
        );
        let metaChanged = false;
        if (metaMap.get('name') !== boardName || metaMap.get('bgColor') !== boardBgColor) {
          metaChanged = true;
          ydoc.transact(() => {
            metaMap.set('name', boardName);
            metaMap.set('bgColor', boardBgColor);
          }, { source: 'db-seed' });
        }

        return {
          name: boardName,
          bgColor: boardBgColor,
          seqNum: maxSeq,
          fromSnapshot: true,
          encodedState: metaChanged ? null : Buffer.from(fullState),
        };
      } finally {
        tempDoc.destroy();
      }
    } catch {
      // Corrupt snapshot or update blob — fall back safely to normalized SQL rows
    }
  }

  const boardName = String(boardRow?.name || '');
  const boardBgColor = normalizeColor(boardRow?.bgColor, '#F8FAFC');

  const rows = await listBoardObjects(boardId);
  const objectsMap = ydoc.getMap('objects');
  const metaMap = ydoc.getMap('meta');

  ydoc.transact(() => {
    metaMap.set('name', boardName);
    metaMap.set('bgColor', boardBgColor);
    for (const row of rows) {
      const clean = sanitizeCrdtObject(boardId, row.id, row);
      if (!clean) continue;
      let objMap = objectsMap.get(clean.id);
      if (!(objMap instanceof Y.Map)) {
        objMap = new Y.Map();
        objectsMap.set(clean.id, objMap);
      }
      writeObjectToYMap(objMap, clean);
    }
  }, { source: 'db-seed' });

  return { name: boardName, bgColor: boardBgColor, seqNum: 0, fromSnapshot: false };
}

/**
 * Persists dirty object upserts, deletions, and board metadata updates in one MySQL transaction.
 *
 * @param {string} boardId
 * @param {Y.Doc} ydoc
 * @param {{ upserts: Set<string>, deletes: Set<string>, metaKeys: Set<string> }} dirty
 * @returns {Promise<{upserted: number, deleted: number, metaUpdated: number}>}
 */
export async function flushDirtyRoomToDb(boardId, ydoc, dirty) {
  const upsertIds = [...dirty.upserts];
  const deleteIds = [...dirty.deletes];
  const metaKeys = [...dirty.metaKeys];

  if (upsertIds.length === 0 && deleteIds.length === 0 && metaKeys.length === 0) {
    return { upserted: 0, deleted: 0, metaUpdated: 0 };
  }

  // Snapshot and clear sets before awaiting DB I/O so concurrent edits stay queued for next flush
  dirty.upserts.clear();
  dirty.deletes.clear();
  dirty.metaKeys.clear();

  const objectsMap = ydoc.getMap('objects');
  const metaMap = ydoc.getMap('meta');
  const objsToSave = [];
  for (const id of upsertIds) {
    const clean = yEntryToPlainObject(boardId, id, objectsMap.get(id));
    if (clean) objsToSave.push(clean);
  }

  let upserted = 0;
  let deleted = 0;
  let metaUpdated = 0;

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    for (const obj of objsToSave) {
      await conn.query(
        `INSERT INTO board_objects (
           id, board_id, type, x, y, w, h, text, color, rotation,
           text_color, font_family, font_size, is_bold, is_italic, bg_color,
           flip_x, flip_y, text_align, text_valign, z_index
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           type = VALUES(type),
           x = VALUES(x),
           y = VALUES(y),
           w = VALUES(w),
           h = VALUES(h),
           text = VALUES(text),
           color = VALUES(color),
           rotation = VALUES(rotation),
           text_color = VALUES(text_color),
           font_family = VALUES(font_family),
           font_size = VALUES(font_size),
           is_bold = VALUES(is_bold),
           is_italic = VALUES(is_italic),
           bg_color = VALUES(bg_color),
           flip_x = VALUES(flip_x),
           flip_y = VALUES(flip_y),
           text_align = VALUES(text_align),
           text_valign = VALUES(text_valign),
           z_index = VALUES(z_index)`,
        [
          obj.id,
          boardId,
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
        ],
      );
      upserted += 1;
    }

    if (deleteIds.length > 0) {
      const placeholders = deleteIds.map(() => '?').join(', ');
      const [delRes] = await conn.query(
        `DELETE FROM board_objects WHERE board_id = ? AND id IN (${placeholders})`,
        [boardId, ...deleteIds],
      );
      deleted = Number(delRes?.affectedRows ?? deleteIds.length);
    }

    if (metaKeys.length > 0) {
      const metaFields = [];
      const metaVals = [];
      if (metaKeys.includes('bgColor')) {
        metaFields.push('bg_color = ?');
        metaVals.push(normalizeColor(metaMap.get('bgColor'), '#F8FAFC'));
      }
      if (metaKeys.includes('name')) {
        const nextName = String(metaMap.get('name') || '').trim().slice(0, 120);
        if (nextName) {
          metaFields.push('name = ?');
          metaVals.push(nextName);
        }
      }
      if (metaFields.length > 0) {
        metaFields.push('updated_at = CURRENT_TIMESTAMP');
        await conn.query(
          `UPDATE boards SET ${metaFields.join(', ')} WHERE id = ?`,
          [...metaVals, boardId],
        );
        metaUpdated += 1;
      }
    } else if (upserted > 0 || deleted > 0) {
      await conn.query('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [boardId]);
    }

    await conn.commit();
  } catch (err) {
    // Re-queue failed IDs so data is not lost on transient error
    for (const id of upsertIds) dirty.upserts.add(id);
    for (const id of deleteIds) dirty.deletes.add(id);
    for (const k of metaKeys) dirty.metaKeys.add(k);
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  return { upserted, deleted, metaUpdated };
}
