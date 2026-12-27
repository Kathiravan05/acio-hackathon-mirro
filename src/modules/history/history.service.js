/**
 * M4 Persistence & Version History business logic:
 * snapshot compaction, incremental update replay, manual/auto restore points, and live CRDT restore.
 * @module modules/history/history.service
 */
import * as Y from 'yjs';
import { pool } from '../../database/pool.js';
import { makeId } from '../../utils/crypto.js';
import { normalizeColor } from '../../utils/validation.js';
import { logActivity } from '../../utils/logger.js';
import { defaultRoomManager } from '../realtime/realtime.rooms.js';
import { seedRoomDocFromDb, yEntryToPlainObject } from '../realtime/realtime.sync.js';
import {
  getLatestSnapshot,
  getUpdateLogStats,
  compactBoardSnapshot,
  encodeSnapshotBlob,
  listBoardVersions,
  findBoardVersionById,
  insertBoardVersion,
  pruneOldVersions,
} from './history.model.js';

export const COMPACTION_UPDATE_THRESHOLD = 40;
export const COMPACTION_BYTE_THRESHOLD = 512 * 1024;
export const MAX_VERSIONS_PER_BOARD = 30;
const ALLOWED_VERSION_SOURCES = new Set(['auto', 'manual', 'restore']);

function sanitizeVersionLabel(rawLabel, fallback = 'Saved version') {
  const cleaned = String(rawLabel || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  return cleaned || fallback;
}

/**
 * Loads the current canonical Y.Doc state for a board (reuses active room if loaded in RAM).
 * @param {string} boardId
 * @returns {Promise<{stateBlob: Buffer, objectCount: number, boardName: string, bgColor: string, objects: Array<object>}>}
 */
export async function captureBoardState(boardId) {
  const liveEncoded = defaultRoomManager.getEncodedSyncState(boardId);
  const doc = new Y.Doc();
  try {
    if (liveEncoded) {
      Y.applyUpdate(doc, Buffer.from(liveEncoded, 'base64'));
    } else {
      await seedRoomDocFromDb(boardId, doc);
    }

    const objectsMap = doc.getMap('objects');
    const metaMap = doc.getMap('meta');
    const objects = [];
    for (const [objId, entry] of objectsMap.entries()) {
      const clean = yEntryToPlainObject(boardId, objId, entry);
      if (clean) objects.push(clean);
    }
    const stateBlob = Buffer.from(Y.encodeStateAsUpdate(doc));
    const boardName = String(metaMap.get('name') || '').trim().slice(0, 120);
    const bgColor = normalizeColor(metaMap.get('bgColor'), '#F8FAFC');
    return { stateBlob, objectCount: objects.length, boardName, bgColor, objects };
  } finally {
    doc.destroy();
  }
}

/**
 * Lists version history entries (metadata only) and compaction stats for a board.
 * @param {string} boardId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function getBoardVersionHistory(boardId) {
  const [versions, snapshot, updateStats] = await Promise.all([
    listBoardVersions(boardId, 50),
    getLatestSnapshot(boardId, { includeBlob: false }).catch(() => null),
    getUpdateLogStats(boardId).catch(() => ({ count: 0, totalBytes: 0, maxSeq: 0 })),
  ]);
  return {
    status: 200,
    body: {
      versions,
      compaction: {
        hasSnapshot: Boolean(snapshot),
        snapshotSeq: snapshot?.seqNum || 0,
        snapshotBytes: snapshot?.byteSize || 0,
        snapshotObjects: snapshot?.objectCount || 0,
        pendingUpdates: updateStats.count,
        pendingUpdateBytes: updateStats.totalBytes,
      },
    },
  };
}

/**
 * Saves a manual or automatic version restore point from the board's live CRDT state.
 * @param {string} boardId
 * @param {string|null} userId
 * @param {{label?: string, source?: string}} [options]
 * @returns {Promise<{status: number, body: object}>}
 */
export async function createBoardVersion(boardId, userId, { label, source = 'manual' } = {}) {
  const safeSource = ALLOWED_VERSION_SOURCES.has(source) ? source : 'manual';
  const safeLabel = sanitizeVersionLabel(
    label,
    safeSource === 'auto' ? 'Auto checkpoint' : `Snapshot ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
  );

  const captured = await captureBoardState(boardId);
  const versionId = makeId('ver');
  const created = await insertBoardVersion({
    id: versionId,
    boardId,
    label: safeLabel,
    source: safeSource,
    stateBlob: captured.stateBlob,
    objectCount: captured.objectCount,
    createdBy: userId || null,
  });
  await pruneOldVersions(boardId, MAX_VERSIONS_PER_BOARD).catch(() => 0);

  await logActivity(
    boardId,
    userId,
    'board.version_saved',
    `Saved version "${safeLabel}" (${captured.objectCount} objects)`,
  );

  return { status: 201, body: { version: created } };
}

/**
 * Compacts all incremental board_updates into a single fresh board_snapshots row.
 * @param {string} boardId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function compactBoard(boardId) {
  const [captured, stats, latestSnap] = await Promise.all([
    captureBoardState(boardId),
    getUpdateLogStats(boardId),
    getLatestSnapshot(boardId, { includeBlob: false }),
  ]);
  const nextSeq = Math.max(stats.maxSeq, latestSnap?.seqNum || 0) + 1;
  const result = await compactBoardSnapshot({
    boardId,
    seqNum: nextSeq,
    stateBlob: captured.stateBlob,
    objectCount: captured.objectCount,
  });
  defaultRoomManager.markRoomCompacted(boardId, nextSeq);
  return { status: 200, body: { ok: true, compaction: result } };
}

/**
 * Persists a full restored snapshot back to board_objects, boards metadata, and board_snapshots.
 * @param {string} boardId
 * @param {{objects: Array<object>, boardName: string, bgColor: string, stateBlob: Buffer}} restored
 * @param {number} nextSeq
 */
async function persistRestoredStateToDb(boardId, restored, nextSeq) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // Upsert restored objects in place so existing IDs are never deleted
    // (a blanket DELETE triggers ON DELETE SET NULL on board_comments.object_id).
    const keepIds = [];
    for (const obj of restored.objects) {
      keepIds.push(obj.id);
      await conn.query(
        `INSERT INTO board_objects (
           id, board_id, type, x, y, w, h, text, color, rotation,
           text_color, font_family, font_size, is_bold, is_italic, bg_color,
           flip_x, flip_y, text_align, text_valign, z_index
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           board_id = VALUES(board_id),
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
    }

    if (keepIds.length > 0) {
      const placeholders = keepIds.map(() => '?').join(', ');
      await conn.query(
        `DELETE FROM board_objects WHERE board_id = ? AND id NOT IN (${placeholders})`,
        [boardId, ...keepIds],
      );
    } else {
      await conn.query('DELETE FROM board_objects WHERE board_id = ?', [boardId]);
    }

    const metaFields = ['bg_color = ?', 'updated_at = CURRENT_TIMESTAMP'];
    const metaVals = [restored.bgColor];
    if (restored.boardName) {
      metaFields.unshift('name = ?');
      metaVals.unshift(restored.boardName);
    }
    await conn.query(`UPDATE boards SET ${metaFields.join(', ')} WHERE id = ?`, [...metaVals, boardId]);

    const storedSnapBlob = encodeSnapshotBlob(restored.stateBlob);
    await conn.query(
      `INSERT INTO board_snapshots (board_id, seq_num, state_blob, object_count, byte_size, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         seq_num = VALUES(seq_num),
         state_blob = VALUES(state_blob),
         object_count = VALUES(object_count),
         byte_size = VALUES(byte_size),
         updated_at = VALUES(updated_at)`,
      [boardId, nextSeq, storedSnapBlob, restored.objects.length, storedSnapBlob.length, Date.now()],
    );
    await conn.query('DELETE FROM board_updates WHERE board_id = ?', [boardId]);
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Restores a saved version safely:
 * 1) Auto-saves a pre-restore safety backup version,
 * 2) Decodes target version snapshot,
 * 3) Atomically updates MySQL board_objects + boards + board_snapshots,
 * 4) Propagates the restored state live into any active Y.Doc room via WebSocket.
 *
 * @param {string} boardId
 * @param {string} versionId
 * @param {string|null} userId
 * @returns {Promise<{status: number, body: object}>}
 */
export async function restoreBoardVersion(boardId, versionId, userId) {
  const target = await findBoardVersionById(boardId, versionId);
  if (!target || !target.stateBlob) {
    return { status: 404, body: { error: 'Version not found.' } };
  }

  // Decode target snapshot first so corrupt blobs fail cleanly before modifying anything
  const targetDoc = new Y.Doc();
  let restored;
  try {
    Y.applyUpdate(targetDoc, new Uint8Array(target.stateBlob));
    const objectsMap = targetDoc.getMap('objects');
    const metaMap = targetDoc.getMap('meta');
    const objects = [];
    for (const [objId, entry] of objectsMap.entries()) {
      const clean = yEntryToPlainObject(boardId, objId, entry);
      if (clean) objects.push(clean);
    }
    restored = {
      objects,
      boardName: String(metaMap.get('name') || '').trim().slice(0, 120),
      bgColor: normalizeColor(metaMap.get('bgColor'), '#F8FAFC'),
      stateBlob: Buffer.from(Y.encodeStateAsUpdate(targetDoc)),
    };
  } catch {
    return { status: 422, body: { error: 'Saved version snapshot could not be decoded.' } };
  } finally {
    targetDoc.destroy();
  }

  // Save a reversible backup before overwriting current board state
  const current = await captureBoardState(boardId);
  const backupId = makeId('ver');
  await insertBoardVersion({
    id: backupId,
    boardId,
    label: sanitizeVersionLabel(`Before restore: ${target.label}`, 'Before restore'),
    source: 'restore',
    stateBlob: current.stateBlob,
    objectCount: current.objectCount,
    createdBy: userId || null,
  });

  const [stats, latestSnap] = await Promise.all([
    getUpdateLogStats(boardId),
    getLatestSnapshot(boardId, { includeBlob: false }),
  ]);
  const nextSeq = Math.max(stats.maxSeq, latestSnap?.seqNum || 0) + 1;

  // When an active room is in RAM, mutate its Y.Doc FIRST and save its post-restore
  // encoded state to board_snapshots so connected clients keep continuous Yjs vector clocks.
  const hasLiveRoom = Boolean(defaultRoomManager.getEncodedSyncState(boardId));
  let restoreDelta = null;
  let stateBlobToPersist = restored.stateBlob;

  if (hasLiveRoom) {
    if (typeof defaultRoomManager.flushRoom === 'function') {
      await defaultRoomManager.flushRoom(boardId).catch(() => null);
    }
    restoreDelta = defaultRoomManager.replaceRoomState(
      boardId,
      restored.objects,
      {
        name: restored.boardName || undefined,
        bgColor: restored.bgColor,
      },
      { broadcast: false },
    );
    const liveEncoded = defaultRoomManager.getEncodedSyncState(boardId);
    if (liveEncoded) {
      stateBlobToPersist = Buffer.from(liveEncoded, 'base64');
    }
  }

  try {
    await persistRestoredStateToDb(
      boardId,
      { ...restored, stateBlob: stateBlobToPersist },
      nextSeq,
    );
  } catch (err) {
    if (hasLiveRoom) {
      defaultRoomManager.replaceRoomState(
        boardId,
        current.objects,
        {
          name: current.boardName || undefined,
          bgColor: current.bgColor,
        },
        { broadcast: false },
      );
    }
    throw err;
  }

  await pruneOldVersions(boardId, MAX_VERSIONS_PER_BOARD).catch(() => 0);
  defaultRoomManager.markRoomCompacted(boardId, nextSeq);
  if (restoreDelta) {
    defaultRoomManager.broadcastSyncDelta(boardId, restoreDelta, 'restore');
  }
  if (typeof defaultRoomManager.broadcastBoardEvent === 'function') {
    defaultRoomManager.broadcastBoardEvent(boardId, {
      type: 'comment:reload',
      boardId,
      reason: 'restore',
    });
  }

  await logActivity(
    boardId,
    userId,
    'board.version_restored',
    `Restored version "${target.label}" (${restored.objects.length} objects)`,
  );

  return {
    status: 200,
    body: {
      ok: true,
      restoredVersionId: target.id,
      backupVersionId: backupId,
      objectCount: restored.objects.length,
      boardName: restored.boardName,
      bgColor: restored.bgColor,
    },
  };
}
