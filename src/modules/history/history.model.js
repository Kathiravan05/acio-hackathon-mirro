/**
 * MySQL persistence helpers for M4 CRDT snapshots, incremental updates, and version history.
 * @module modules/history/history.model
 */
import zlib from 'node:zlib';
import { pool } from '../../database/pool.js';

/**
 * Gzip-compresses a binary Yjs state blob for smaller MySQL storage & faster WAN transfer.
 * Leaves already-gzipped buffers untouched.
 * @param {Buffer|Uint8Array} blob
 * @returns {Buffer}
 */
export function encodeSnapshotBlob(blob) {
  const buf = Buffer.from(blob);
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return buf;
  }
  return zlib.gzipSync(buf, { level: 6 });
}

/**
 * Decodes a stored snapshot/version blob, transparently handling gzipped and legacy uncompressed blobs.
 * @param {Buffer|Uint8Array|null} blob
 * @returns {Buffer|null}
 */
export function decodeSnapshotBlob(blob) {
  if (!blob) return null;
  const buf = Buffer.from(blob);
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return zlib.gunzipSync(buf);
  }
  return buf;
}

/**
 * Fetches the latest compacted Yjs snapshot for a board, if any.
 * @param {string} boardId
 * @param {{ includeBlob?: boolean }} [options]
 * @returns {Promise<{boardId: string, seqNum: number, stateBlob: Buffer|null, objectCount: number, byteSize: number, updatedAt: number}|null>}
 */
export async function getLatestSnapshot(boardId, { includeBlob = true } = {}) {
  const sql = includeBlob
    ? `SELECT board_id AS boardId, seq_num AS seqNum, state_blob AS stateBlob,
              object_count AS objectCount, byte_size AS byteSize, updated_at AS updatedAt
       FROM board_snapshots
       WHERE board_id = ?`
    : `SELECT board_id AS boardId, seq_num AS seqNum,
              object_count AS objectCount, byte_size AS byteSize, updated_at AS updatedAt
       FROM board_snapshots
       WHERE board_id = ?`;
  const [rows] = await pool.query(sql, [boardId]);
  if (!rows || rows.length === 0) return null;
  const row = rows[0];
  let stateBlob = null;
  if (includeBlob && row.stateBlob) {
    try {
      stateBlob = decodeSnapshotBlob(row.stateBlob);
    } catch {
      stateBlob = Buffer.from(row.stateBlob);
    }
  }
  return {
    boardId: row.boardId,
    seqNum: Number(row.seqNum || 0),
    stateBlob,
    objectCount: Number(row.objectCount || 0),
    byteSize: Number(row.byteSize || 0),
    updatedAt: Number(row.updatedAt || 0),
  };
}

/**
 * Fetches incremental Yjs updates newer than a compacted snapshot sequence number.
 * @param {string} boardId
 * @param {number} afterSeqNum
 * @returns {Promise<Array<{id: number, seqNum: number, updateBlob: Buffer, byteSize: number, createdAt: number}>>}
 */
export async function listUpdatesAfterSeq(boardId, afterSeqNum = 0) {
  const [rows] = await pool.query(
    `SELECT id, seq_num AS seqNum, update_blob AS updateBlob, byte_size AS byteSize, created_at AS createdAt
     FROM board_updates
     WHERE board_id = ? AND seq_num > ?
     ORDER BY seq_num ASC, id ASC`,
    [boardId, Number(afterSeqNum || 0)],
  );
  return (rows || []).map((r) => ({
    id: Number(r.id),
    seqNum: Number(r.seqNum || 0),
    updateBlob: r.updateBlob ? Buffer.from(r.updateBlob) : Buffer.alloc(0),
    byteSize: Number(r.byteSize || 0),
    createdAt: Number(r.createdAt || 0),
  }));
}

/**
 * Returns the current count and total bytes of uncompacted incremental updates for a board.
 * @param {string} boardId
 * @returns {Promise<{count: number, totalBytes: number, maxSeq: number}>}
 */
export async function getUpdateLogStats(boardId) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS cnt, COALESCE(SUM(byte_size), 0) AS totalBytes, COALESCE(MAX(seq_num), 0) AS maxSeq
     FROM board_updates
     WHERE board_id = ?`,
    [boardId],
  );
  const row = rows?.[0] || {};
  return {
    count: Number(row.cnt || 0),
    totalBytes: Number(row.totalBytes || 0),
    maxSeq: Number(row.maxSeq || 0),
  };
}

/**
 * Appends a single merged incremental Yjs delta into board_updates.
 * @param {string} boardId
 * @param {number} seqNum
 * @param {Buffer|Uint8Array} updateBlob
 * @param {number} [createdAt]
 */
export async function appendBoardUpdate(boardId, seqNum, updateBlob, createdAt = Date.now()) {
  const buf = Buffer.from(updateBlob);
  await pool.query(
    `INSERT INTO board_updates (board_id, seq_num, update_blob, byte_size, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [boardId, Number(seqNum), buf, buf.length, Number(createdAt)],
  );
  return { seqNum: Number(seqNum), byteSize: buf.length };
}

/**
 * Atomically upserts a compacted snapshot and removes all incremental updates up to seqNum.
 * @param {{boardId: string, seqNum: number, stateBlob: Buffer|Uint8Array, objectCount: number, updatedAt?: number}} params
 */
export async function compactBoardSnapshot({ boardId, seqNum, stateBlob, objectCount, updatedAt = Date.now() }) {
  const buf = encodeSnapshotBlob(stateBlob);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      `INSERT INTO board_snapshots (board_id, seq_num, state_blob, object_count, byte_size, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         seq_num = VALUES(seq_num),
         state_blob = VALUES(state_blob),
         object_count = VALUES(object_count),
         byte_size = VALUES(byte_size),
         updated_at = VALUES(updated_at)`,
      [boardId, Number(seqNum), buf, Number(objectCount || 0), buf.length, Number(updatedAt)],
    );
    const [delRes] = await conn.query(
      'DELETE FROM board_updates WHERE board_id = ? AND seq_num <= ?',
      [boardId, Number(seqNum)],
    );
    await conn.commit();
    return {
      boardId,
      seqNum: Number(seqNum),
      objectCount: Number(objectCount || 0),
      byteSize: buf.length,
      prunedUpdates: Number(delRes?.affectedRows || 0),
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * Lists saved version metadata for a board (omits heavy binary blobs).
 * @param {string} boardId
 * @param {number} [limit=50]
 */
export async function listBoardVersions(boardId, limit = 50) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit || 50)));
  const [rows] = await pool.query(
    `SELECT v.id, v.board_id AS boardId, v.label, v.source,
            v.object_count AS objectCount, v.byte_size AS byteSize,
            v.created_by AS createdBy, COALESCE(u.name, 'System') AS createdByName,
            v.created_at AS createdAt
     FROM board_versions v
     LEFT JOIN users u ON u.id = v.created_by
     WHERE v.board_id = ?
     ORDER BY v.created_at DESC
     LIMIT ?`,
    [boardId, safeLimit],
  );
  return (rows || []).map((r) => ({
    id: r.id,
    boardId: r.boardId,
    label: r.label,
    source: r.source,
    objectCount: Number(r.objectCount || 0),
    byteSize: Number(r.byteSize || 0),
    createdBy: r.createdBy || null,
    createdByName: r.createdByName || 'System',
    createdAt: Number(r.createdAt || 0),
  }));
}

/**
 * Fetches a single saved version including its binary Yjs state blob.
 * @param {string} boardId
 * @param {string} versionId
 */
export async function findBoardVersionById(boardId, versionId) {
  const [rows] = await pool.query(
    `SELECT id, board_id AS boardId, label, source, state_blob AS stateBlob,
            object_count AS objectCount, byte_size AS byteSize,
            created_by AS createdBy, created_at AS createdAt
     FROM board_versions
     WHERE board_id = ? AND id = ?`,
    [boardId, versionId],
  );
  if (!rows || rows.length === 0) return null;
  const r = rows[0];
  let stateBlob = null;
  if (r.stateBlob) {
    try {
      stateBlob = decodeSnapshotBlob(r.stateBlob);
    } catch {
      stateBlob = Buffer.from(r.stateBlob);
    }
  }
  return {
    id: r.id,
    boardId: r.boardId,
    label: r.label,
    source: r.source,
    stateBlob,
    objectCount: Number(r.objectCount || 0),
    byteSize: Number(r.byteSize || 0),
    createdBy: r.createdBy || null,
    createdAt: Number(r.createdAt || 0),
  };
}

/**
 * Inserts a new board version restore point.
 * @param {{id: string, boardId: string, label: string, source: string, stateBlob: Buffer|Uint8Array, objectCount: number, createdBy: string|null, createdAt?: number}} version
 */
export async function insertBoardVersion({
  id,
  boardId,
  label,
  source = 'manual',
  stateBlob,
  objectCount,
  createdBy = null,
  createdAt = Date.now(),
}) {
  const buf = encodeSnapshotBlob(stateBlob);
  await pool.query(
    `INSERT INTO board_versions (id, board_id, label, source, state_blob, object_count, byte_size, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, boardId, label, source, buf, Number(objectCount || 0), buf.length, createdBy, Number(createdAt)],
  );
  return {
    id,
    boardId,
    label,
    source,
    objectCount: Number(objectCount || 0),
    byteSize: buf.length,
    createdBy,
    createdAt: Number(createdAt),
  };
}

/**
 * Keeps at most maxVersions recent versions per board to bound storage on low-RAM hosts.
 * @param {string} boardId
 * @param {number} [maxVersions=30]
 */
export async function pruneOldVersions(boardId, maxVersions = 30) {
  const keep = Math.max(5, Math.min(200, Number(maxVersions || 30)));
  const [rows] = await pool.query(
    `SELECT id FROM board_versions
     WHERE board_id = ?
     ORDER BY created_at DESC`,
    [boardId],
  );
  if (!rows || rows.length <= keep) return 0;
  const idsToDelete = rows.slice(keep).map((r) => r.id);
  const placeholders = idsToDelete.map(() => '?').join(', ');
  const [delRes] = await pool.query(
    `DELETE FROM board_versions WHERE board_id = ? AND id IN (${placeholders})`,
    [boardId, ...idsToDelete],
  );
  return Number(delRes?.affectedRows || 0);
}
