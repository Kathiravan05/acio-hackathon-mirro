/**
 * Lazy per-board Y.Doc room lifecycle manager.
 * Enforces server-side RBAC on CRDT mutations, debounces MySQL persistence,
 * broadcasts REST mutations into active rooms, and evicts idle rooms cleanly to save RAM.
 * @module modules/realtime/realtime.rooms
 */
import * as Y from 'yjs';
import { hasBoardRole } from '../../utils/crypto.js';
import { normalizeColor } from '../../utils/validation.js';
import { shortSnippet } from '../../utils/format.js';
import { logActivity } from '../../utils/logger.js';
import {
  flushDirtyRoomToDb,
  sanitizeCrdtObject,
  seedRoomDocFromDb,
  writeObjectToYMap,
  yEntryToPlainObject,
} from './realtime.sync.js';
import { appendBoardUpdate, compactBoardSnapshot } from '../history/history.model.js';

const MAX_UPDATE_BYTES = 200 * 1024;
const COMPACTION_UPDATE_THRESHOLD = 40;
const COMPACTION_BYTE_THRESHOLD = 512 * 1024;

function formatObjectLabel(type) {
  if (type === 'sticky') return 'sticky note';
  if (type === 'halfcircle') return 'half circle';
  return type || 'object';
}

async function processPendingRoomLogs(boardId, ydoc, logs) {
  if (!logs || logs.length === 0) return;

  const byUser = new Map();
  for (const entry of logs) {
    const uId = entry.userId || null;
    let group = byUser.get(uId);
    if (!group) {
      group = {
        adds: new Set(),
        deletes: new Map(),
        updates: new Map(),
        renames: [],
        bgColors: [],
      };
      byUser.set(uId, group);
    }

    if (entry.action === 'add') {
      group.adds.add(entry.objId);
    } else if (entry.action === 'delete') {
      group.deletes.set(entry.objId, entry.deletedInfo || null);
    } else if (entry.action === 'update') {
      let fieldSet = group.updates.get(entry.objId);
      if (!fieldSet) {
        fieldSet = new Set();
        group.updates.set(entry.objId, fieldSet);
      }
      if (entry.fields) {
        for (const f of entry.fields) fieldSet.add(f);
      }
    } else if (entry.action === 'rename') {
      group.renames.push(entry.name);
    } else if (entry.action === 'bgColor') {
      group.bgColors.push(entry.color);
    }
  }

  const objectsMap = ydoc.getMap('objects');

  for (const [userId, group] of byUser.entries()) {
    // Reconcile adds and deletes within the same debounce window
    for (const objId of group.adds) {
      if (group.deletes.has(objId)) {
        group.adds.delete(objId);
        group.deletes.delete(objId);
        group.updates.delete(objId);
      }
    }

    // Newly added objects shouldn't also be logged as updated
    for (const objId of group.adds) {
      group.updates.delete(objId);
    }

    // 1. Log object additions
    if (group.adds.size === 1) {
      const objId = [...group.adds][0];
      const obj = yEntryToPlainObject(boardId, objId, objectsMap.get(objId));
      if (obj) {
        const snippet = shortSnippet(obj.text);
        const label = formatObjectLabel(obj.type);
        const details = snippet ? `Added ${label} "${snippet}"` : `Added ${label}`;
        await logActivity(boardId, userId, 'object.added', details);
      } else {
        await logActivity(boardId, userId, 'object.added', 'Added object');
      }
    } else if (group.adds.size > 1) {
      await logActivity(boardId, userId, 'object.added', `Batch added ${group.adds.size} objects`);
    }

    // 2. Log object updates
    if (group.updates.size === 1) {
      const [objId, fieldSet] = [...group.updates.entries()][0];
      const obj = yEntryToPlainObject(boardId, objId, objectsMap.get(objId));
      if (obj) {
        const label = formatObjectLabel(obj.type);
        const parts = [];
        if (fieldSet.has('text')) {
          const snippet = shortSnippet(obj.text);
          parts.push(snippet ? `edited text to "${snippet}"` : 'cleared text');
        }
        if (fieldSet.has('color')) parts.push('changed color');
        if (fieldSet.has('textColor')) parts.push('changed text color');
        if (fieldSet.has('fontFamily') || fieldSet.has('fontSize')) parts.push('changed font');
        if (fieldSet.has('rotation')) parts.push(`rotated to ${obj.rotation}°`);
        if (fieldSet.has('w') || fieldSet.has('h')) parts.push('resized');
        if (fieldSet.has('x') || fieldSet.has('y')) parts.push('moved');
        if (fieldSet.has('zIndex')) parts.push('reordered layer');
        if (fieldSet.has('type')) parts.push(`changed type to ${obj.type}`);

        const details = parts.length > 0
          ? `Updated ${label}: ${parts.join(', ')}`
          : `Updated ${label}`;
        await logActivity(boardId, userId, 'object.updated', details);
      }
    } else if (group.updates.size > 1) {
      await logActivity(boardId, userId, 'object.updated', `Batch updated ${group.updates.size} objects`);
    }

    // 3. Log object deletions
    if (group.deletes.size === 1) {
      const [, info] = [...group.deletes.entries()][0];
      const label = formatObjectLabel(info?.type);
      const snippet = shortSnippet(info?.text);
      const details = snippet ? `Deleted ${label} "${snippet}"` : `Deleted ${label}`;
      await logActivity(boardId, userId, 'object.deleted', details);
    } else if (group.deletes.size > 1) {
      await logActivity(boardId, userId, 'object.deleted', `Batch deleted ${group.deletes.size} objects`);
    }

    // 4. Log background color changes
    if (group.bgColors.length > 0) {
      const color = group.bgColors[group.bgColors.length - 1];
      await logActivity(boardId, userId, 'board.background', `Changed background color to ${color}`);
    }

    // 5. Log board renames
    if (group.renames.length > 0) {
      const name = group.renames[group.renames.length - 1];
      await logActivity(boardId, userId, 'board.renamed', `Renamed board to "${name}"`);
    }
  }
}

/**
 * Creates a room manager instance tracking active Y.Doc instances per boardId.
 *
 * @param {object} [options]
 * @param {number} [options.flushDebounceMs=180]
 * @param {number} [options.idleEvictMs=15000]
 */
export function createRoomManager({
  flushDebounceMs = 180,
  idleEvictMs = 15000,
} = {}) {
  /**
   * @type {Map<string, {
   *   boardId: string,
   *   ydoc: Y.Doc,
   *   sockets: Set<unknown>,
   *   dirty: { upserts: Set<string>, deletes: Set<string>, metaKeys: Set<string> },
   *   pendingLogs: Array<object>,
   *   flushTimer: ReturnType<typeof setTimeout>|null,
   *   evictTimer: ReturnType<typeof setTimeout>|null,
   *   loadingPromise: Promise<void>|null,
   *   lastOwnerName: string,
   *   onBroadcast: ((boardId: string, payload: object, opts?: { excludeWs?: unknown }) => void)|null,
   * }>}
   */
  const rooms = new Map();
  let defaultBroadcast = null;
  let defaultAccessChange = null;
  let defaultUserNotify = null;

  function setBroadcastHandler(fn) {
    defaultBroadcast = typeof fn === 'function' ? fn : null;
  }

  function setAccessChangeHandler(fn) {
    defaultAccessChange = typeof fn === 'function' ? fn : null;
  }

  function setUserNotifyHandler(fn) {
    defaultUserNotify = typeof fn === 'function' ? fn : null;
  }

  function notifyAccessChange(boardId, userId, nextRole) {
    if (!defaultAccessChange || !boardId || !userId) return 0;
    return defaultAccessChange(boardId, userId, nextRole);
  }

  function broadcastBoardEvent(boardId, payload) {
    if (!defaultBroadcast || !boardId || !payload) return 0;
    return defaultBroadcast(boardId, payload);
  }

  function notifyUser(userId, payload) {
    if (!defaultUserNotify || !userId || !payload) return 0;
    return defaultUserNotify(userId, payload);
  }

  function scheduleFlush(room) {
    if (room.flushTimer) clearTimeout(room.flushTimer);
    room.flushTimer = setTimeout(() => {
      room.flushTimer = null;
      flushRoom(room.boardId).catch((err) => {
        console.error(`Realtime DB flush failed for ${room.boardId}:`, err.message);
      });
    }, flushDebounceMs);
    if (typeof room.flushTimer.unref === 'function') {
      room.flushTimer.unref();
    }
  }

  function hasPendingPersistence(room) {
    return (
      room.dirty.upserts.size > 0
      || room.dirty.deletes.size > 0
      || room.dirty.metaKeys.size > 0
      || room.pendingLogs.length > 0
    );
  }

  function scheduleEviction(room) {
    if (room.evictTimer) clearTimeout(room.evictTimer);
    room.evictTimer = setTimeout(() => {
      room.evictTimer = null;
      const cur = rooms.get(room.boardId);
      if (!cur || cur.sockets.size > 0) return;
      if (hasPendingPersistence(cur)) {
        // Retry flushing dirty edits/logs before evicting so transient DB errors never lose data
        flushRoom(cur.boardId)
          .then(() => {
            const latest = rooms.get(room.boardId);
            if (!latest || latest.sockets.size > 0) return;
            if (hasPendingPersistence(latest)) {
              scheduleEviction(latest);
              return;
            }
            if (latest.flushTimer) {
              clearTimeout(latest.flushTimer);
              latest.flushTimer = null;
            }
            latest.ydoc.destroy();
            rooms.delete(room.boardId);
          })
          .catch((err) => {
            console.error(`Pre-eviction flush failed for ${room.boardId}:`, err.message);
            const latest = rooms.get(room.boardId);
            if (latest && latest.sockets.size === 0) {
              scheduleEviction(latest);
            }
          });
        return;
      }
      if (cur.flushTimer) {
        clearTimeout(cur.flushTimer);
        cur.flushTimer = null;
      }
      cur.ydoc.destroy();
      rooms.delete(room.boardId);
    }, idleEvictMs);
    if (typeof room.evictTimer.unref === 'function') {
      room.evictTimer.unref();
    }
  }

  function attachDocObservers(room) {
    const objectsMap = room.ydoc.getMap('objects');
    const metaMap = room.ydoc.getMap('meta');

    objectsMap.observeDeep((events, tr) => {
      room.cachedSyncState = null;
      const src = tr?.origin?.source;
      if (src !== 'ws') return;
      const userId = tr?.origin?.userId || null;

      for (const ev of events) {
        if (ev.target === objectsMap) {
          for (const [objId, change] of ev.changes.keys.entries()) {
            if (change.action === 'delete') {
              room.dirty.deletes.add(objId);
              room.dirty.upserts.delete(objId);
              let deletedInfo = null;
              try {
                if (change.oldValue) {
                  const plain = yEntryToPlainObject(room.boardId, objId, change.oldValue);
                  if (plain) {
                    deletedInfo = { type: plain.type, text: plain.text };
                  }
                }
              } catch {
                // Ignore if oldValue cannot be inspected
              }
              room.pendingLogs.push({ userId, action: 'delete', objId, deletedInfo });
            } else if (change.action === 'add') {
              room.dirty.upserts.add(objId);
              room.dirty.deletes.delete(objId);
              room.pendingLogs.push({ userId, action: 'add', objId });
            } else {
              room.dirty.upserts.add(objId);
              room.dirty.deletes.delete(objId);
              const fieldSet = new Set();
              // For top-level entry replacement, diff plain fields when available instead of copying objId keys;
              // Yjs marks replaced nested Y.Maps as deleted (empty oldValue), so fallback logs "Updated <label>".
              try {
                const prevPlain = change.oldValue ? yEntryToPlainObject(room.boardId, objId, change.oldValue) : null;
                const nextPlain = yEntryToPlainObject(room.boardId, objId, objectsMap.get(objId));
                if (prevPlain && nextPlain) {
                  for (const k of Object.keys(nextPlain)) {
                    if (prevPlain[k] !== nextPlain[k]) fieldSet.add(k);
                  }
                }
              } catch {
                // Ignore if oldValue cannot be inspected
              }
              room.pendingLogs.push({ userId, action: 'update', objId, fields: fieldSet });
            }
          }
        } else if (ev.path && ev.path.length > 0) {
          const objId = String(ev.path[0]);
          if (objectsMap.has(objId)) {
            room.dirty.upserts.add(objId);
            room.dirty.deletes.delete(objId);
            const fieldSet = new Set();
            if (ev.changes?.keys) {
              for (const k of ev.changes.keys.keys()) fieldSet.add(k);
            }
            room.pendingLogs.push({ userId, action: 'update', objId, fields: fieldSet });
          }
        }
      }
      scheduleFlush(room);
    });

    metaMap.observe((ev, tr) => {
      room.cachedSyncState = null;
      const src = tr?.origin?.source;
      if (src === 'db-seed' || src === 'rest-sync' || src === 'server-guard' || src === 'redis-sync') return;

      const actorRole = tr?.origin?.role;
      const userId = tr?.origin?.userId || null;
      for (const key of ev.keysChanged) {
        if (key === 'name') {
          if (actorRole !== 'owner') {
            // Protect owner-only board rename privilege at the CRDT layer
            room.lastNameReverted = true;
            room.ydoc.transact(() => {
              metaMap.set('name', room.lastOwnerName);
            }, { source: 'server-guard' });
            continue;
          }
          const nextName = String(metaMap.get('name') || '').trim();
          if (nextName === room.lastOwnerName) continue;
          room.lastOwnerName = nextName;
          room.pendingLogs.push({ userId, action: 'rename', name: nextName });
        }
        if (key === 'bgColor') {
          const nextBg = metaMap.get('bgColor');
          room.pendingLogs.push({ userId, action: 'bgColor', color: nextBg });
        }
        if (key === 'bgColor' || key === 'name') {
          room.dirty.metaKeys.add(key);
        }
      }
      if (room.dirty.metaKeys.size > 0) {
        scheduleFlush(room);
      }
    });
  }

  /**
   * Acquires or initializes a board's active Y.Doc room from MySQL.
   *
   * @param {string} boardId
   */
  async function acquireRoom(boardId) {
    let room = rooms.get(boardId);
    if (!room) {
      const ydoc = new Y.Doc();
      room = {
        boardId,
        ydoc,
        sockets: new Set(),
        dirty: { upserts: new Set(), deletes: new Set(), metaKeys: new Set() },
        pendingLogs: [],
        flushTimer: null,
        flushPromise: null,
        evictTimer: null,
        loadingPromise: null,
        lastOwnerName: '',
        lastNameReverted: false,
        seqNum: 0,
        pendingUpdates: [],
        updatesSinceCompact: 0,
        bytesSinceCompact: 0,
        compacting: false,
        cachedSyncState: null,
        onBroadcast: null,
      };
      attachDocObservers(room);
      rooms.set(boardId, room);
      room.loadingPromise = seedRoomDocFromDb(boardId, ydoc)
        .then((seeded) => {
          room.lastOwnerName = seeded.name;
          room.seqNum = Number(seeded.seqNum || 0);
          if (seeded.encodedState) {
            room.cachedSyncState = Buffer.from(seeded.encodedState).toString('base64');
          }
        })
        .catch((err) => {
          rooms.delete(boardId);
          ydoc.destroy();
          throw err;
        });
    } else if (room.evictTimer) {
      clearTimeout(room.evictTimer);
      room.evictTimer = null;
    }

    if (room.loadingPromise) {
      await room.loadingPromise;
      room.loadingPromise = null;
    }
    return room;
  }

  async function addSocketToRoom(boardId, ws) {
    const room = await acquireRoom(boardId);
    room.sockets.add(ws);
    return room;
  }

  async function releaseRoomSocket(boardId, ws) {
    const room = rooms.get(boardId);
    if (!room) return;
    room.sockets.delete(ws);
    if (room.sockets.size === 0) {
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
      try {
        await flushRoom(boardId);
      } catch (err) {
        console.error(`Final flush failed for ${boardId}:`, err.message);
      }
      if (room.sockets.size === 0) {
        scheduleEviction(room);
      }
    }
  }

  async function runSingleFlushPass(boardId, room) {
    const logsToProcess = room.pendingLogs;
    room.pendingLogs = [];
    const updatesToPersist = room.pendingUpdates;
    room.pendingUpdates = [];
    try {
      const res = await flushDirtyRoomToDb(boardId, room.ydoc, room.dirty);
      if (logsToProcess && logsToProcess.length > 0) {
        await processPendingRoomLogs(boardId, room.ydoc, logsToProcess);
      }

      if (updatesToPersist.length > 0) {
        try {
          const merged = updatesToPersist.length === 1
            ? updatesToPersist[0]
            : Y.mergeUpdates(updatesToPersist);
          const nextSeq = room.seqNum + 1;
          await appendBoardUpdate(boardId, nextSeq, merged);
          room.seqNum = nextSeq;
          room.updatesSinceCompact += updatesToPersist.length;
          room.bytesSinceCompact += merged.byteLength;

          if (
            !room.compacting
            && (room.updatesSinceCompact >= COMPACTION_UPDATE_THRESHOLD
              || room.bytesSinceCompact >= COMPACTION_BYTE_THRESHOLD)
          ) {
            room.compacting = true;
            try {
              const stateBlob = Y.encodeStateAsUpdate(room.ydoc);
              const objectCount = room.ydoc.getMap('objects').size;
              await compactBoardSnapshot({
                boardId,
                seqNum: room.seqNum,
                stateBlob,
                objectCount,
              });
              room.updatesSinceCompact = 0;
              room.bytesSinceCompact = 0;
            } finally {
              room.compacting = false;
            }
          }
        } catch (err) {
          // Non-fatal so legacy schemas or transient snapshot errors never block normalized DB writes
          console.error(`Incremental snapshot flush failed for ${boardId}:`, err.message);
        }
      }

      return res;
    } catch (err) {
      if (logsToProcess && logsToProcess.length > 0) {
        room.pendingLogs = logsToProcess.concat(room.pendingLogs);
      }
      if (updatesToPersist.length > 0) {
        room.pendingUpdates = updatesToPersist.concat(room.pendingUpdates);
      }
      throw err;
    }
  }

  function hasPendingRoomWork(room) {
    return room.dirty.upserts.size > 0
      || room.dirty.deletes.size > 0
      || room.dirty.metaKeys.size > 0
      || room.pendingLogs.length > 0
      || room.pendingUpdates.length > 0;
  }

  async function flushRoom(boardId) {
    const room = rooms.get(boardId);
    if (!room) return { upserted: 0, deleted: 0, metaUpdated: 0 };

    if (room.flushPromise) {
      await room.flushPromise.catch(() => null);
      const currentRoom = rooms.get(boardId);
      if (!currentRoom || !hasPendingRoomWork(currentRoom)) {
        return { upserted: 0, deleted: 0, metaUpdated: 0 };
      }
      return flushRoom(boardId);
    }

    if (room.flushTimer) {
      clearTimeout(room.flushTimer);
      room.flushTimer = null;
    }

    const run = (async () => {
      const totals = { upserted: 0, deleted: 0, metaUpdated: 0 };
      do {
        const res = await runSingleFlushPass(boardId, room);
        totals.upserted += Number(res?.upserted || 0);
        totals.deleted += Number(res?.deleted || 0);
        totals.metaUpdated += Number(res?.metaUpdated || 0);
      } while (hasPendingRoomWork(room));
      return totals;
    })();

    room.flushPromise = run;
    try {
      return await run;
    } finally {
      if (room.flushPromise === run) {
        room.flushPromise = null;
      }
    }
  }

  function getEncodedSyncState(boardId) {
    const room = rooms.get(boardId);
    if (!room) return null;
    if (!room.cachedSyncState) {
      room.cachedSyncState = Buffer.from(Y.encodeStateAsUpdate(room.ydoc)).toString('base64');
    }
    return room.cachedSyncState;
  }

  /**
   * Validates, applies, and returns broadcastable CRDT delta from an authenticated socket.
   *
   * @param {string} boardId
   * @param {string} base64Update
   * @param {{ userId: string, role: string }} actorMeta
   */
  async function applyClientUpdate(boardId, base64Update, actorMeta) {
    if (!hasBoardRole(actorMeta?.role, 'editor')) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        error: `Read-only role (${actorMeta?.role || 'unknown'}) cannot modify this board`,
      };
    }
    if (typeof base64Update !== 'string' || base64Update.length === 0) {
      return { ok: false, code: 'INVALID_UPDATE', error: 'Empty CRDT update payload' };
    }

    let updateBytes;
    try {
      updateBytes = Buffer.from(base64Update, 'base64');
    } catch {
      return { ok: false, code: 'INVALID_UPDATE', error: 'Malformed base64 CRDT payload' };
    }
    if (updateBytes.length === 0 || updateBytes.length > MAX_UPDATE_BYTES) {
      return { ok: false, code: 'INVALID_UPDATE', error: 'CRDT update exceeds allowed size bounds' };
    }

    const room = await acquireRoom(boardId);
    const capturedUpdates = [];
    room.lastNameReverted = false;
    const onDocUpdate = (u, origin) => {
      if (origin?.source === 'ws' || origin?.source === 'server-guard') {
        capturedUpdates.push(u);
      }
    };
    room.ydoc.on('update', onDocUpdate);
    try {
      Y.applyUpdate(room.ydoc, new Uint8Array(updateBytes), {
        source: 'ws',
        userId: actorMeta.userId,
        role: actorMeta.role,
      });
    } catch {
      room.lastNameReverted = false;
      return { ok: false, code: 'INVALID_UPDATE', error: 'Could not decode CRDT update' };
    } finally {
      room.ydoc.off('update', onDocUpdate);
    }

    // Explicitly signaled by metaMap.observe when server-guard reverts a non-owner meta.name edit
    const revertedName = room.lastNameReverted;
    room.lastNameReverted = false;
    const mergedDelta = capturedUpdates.length > 0
      ? Y.mergeUpdates(capturedUpdates)
      : null;
    if (mergedDelta && mergedDelta.byteLength > 0) {
      room.pendingUpdates.push(mergedDelta);
    }
    const broadcastUpdate = mergedDelta
      ? Buffer.from(mergedDelta).toString('base64')
      : Buffer.from(updateBytes).toString('base64');

    return { ok: true, broadcastUpdate, revertedName };
  }

  /**
   * Synchronizes REST API mutations (M1/M2 endpoints) into an active room's Y.Doc and broadcasts delta.
   * Safe no-op if no real-time collaborators are currently connected to this board.
   *
   * @param {string} boardId
   * @param {{ upsertObjects?: Array<object>, deleteIds?: Array<string>, metaPatch?: { name?: string, bgColor?: string } }} mutation
   */
  function applyRestMutation(boardId, mutation) {
    const room = rooms.get(boardId);
    if (!room || !mutation) return null;

    let delta = null;
    const capture = (u, origin) => {
      if (origin?.source === 'rest-sync') {
        delta = u;
      }
    };
    room.ydoc.on('update', capture);
    try {
      room.ydoc.transact(() => {
        const objectsMap = room.ydoc.getMap('objects');
        const metaMap = room.ydoc.getMap('meta');

        if (Array.isArray(mutation.upsertObjects)) {
          for (const rawObj of mutation.upsertObjects) {
            const clean = sanitizeCrdtObject(boardId, rawObj?.id, rawObj);
            if (!clean) continue;
            let objMap = objectsMap.get(clean.id);
            if (!(objMap instanceof Y.Map)) {
              objMap = new Y.Map();
              objectsMap.set(clean.id, objMap);
            }
            writeObjectToYMap(objMap, clean);
          }
        }

        if (Array.isArray(mutation.deleteIds)) {
          for (const delId of mutation.deleteIds) {
            if (objectsMap.has(delId)) {
              objectsMap.delete(delId);
            }
          }
        }

        if (mutation.metaPatch) {
          if (mutation.metaPatch.name !== undefined) {
            const nextName = String(mutation.metaPatch.name || '').trim().slice(0, 120);
            if (nextName) {
              metaMap.set('name', nextName);
              room.lastOwnerName = nextName;
            }
          }
          if (mutation.metaPatch.bgColor !== undefined) {
            metaMap.set('bgColor', normalizeColor(mutation.metaPatch.bgColor, '#F8FAFC'));
          }
        }
      }, { source: 'rest-sync' });
    } finally {
      room.ydoc.off('update', capture);
    }

    if (!delta || delta.length === 0) return null;
    room.pendingUpdates.push(delta);
    scheduleFlush(room);
    const base64Delta = Buffer.from(delta).toString('base64');
    if (defaultBroadcast && room.sockets.size > 0) {
      defaultBroadcast(boardId, {
        type: 'yjs:update',
        update: base64Delta,
        originUserId: 'rest',
      });
    }
    return base64Delta;
  }

  /**
   * Commits an AI facilitator edit (or undo/redo inverse op) as a single atomic Y.Doc CRDT transaction.
   * Acquires the room even when no browser is connected, marks dirty SQL rows + incremental delta log,
   * merges field-level updates without overwriting concurrent user text edits, and broadcasts live.
   *
   * @param {string} boardId
   * @param {{ creates?: Array<object>, updates?: Array<object>, deleteIds?: Array<string>, userId?: string|null, jobId?: string|null }} mutation
   * @returns {Promise<string|null>} Base64 CRDT update delta, or null when no changes occurred.
   */
  async function applyAiMutation(boardId, mutation) {
    if (!mutation) return null;
    const room = await acquireRoom(boardId);
    const {
      creates = [],
      updates = [],
      deleteIds = [],
      userId = null,
      jobId = null,
    } = mutation;

    let delta = null;
    const capture = (u, origin) => {
      if (origin?.source === 'ai-facilitator') {
        delta = delta ? Y.mergeUpdates([delta, u]) : u;
      }
    };
    room.ydoc.on('update', capture);
    try {
      room.ydoc.transact(() => {
        const objectsMap = room.ydoc.getMap('objects');

        if (Array.isArray(creates)) {
          for (const rawObj of creates) {
            const clean = sanitizeCrdtObject(boardId, rawObj?.id, rawObj);
            if (!clean) continue;
            let objMap = objectsMap.get(clean.id);
            if (!(objMap instanceof Y.Map)) {
              objMap = new Y.Map();
              objectsMap.set(clean.id, objMap);
            }
            writeObjectToYMap(objMap, clean);
            room.dirty.upserts.add(clean.id);
            room.dirty.deletes.delete(clean.id);
          }
        }

        if (Array.isArray(updates)) {
          for (const patch of updates) {
            const id = String(patch?.id || '').trim();
            if (!id) continue;
            const existing = objectsMap.get(id);
            if (!(existing instanceof Y.Map)) continue;
            const prev = existing.toJSON();
            const merged = sanitizeCrdtObject(boardId, id, { ...prev, ...patch, id });
            if (!merged) continue;
            writeObjectToYMap(existing, merged);
            room.dirty.upserts.add(id);
            room.dirty.deletes.delete(id);
          }
        }

        if (Array.isArray(deleteIds)) {
          for (const delId of deleteIds) {
            const id = String(delId || '').trim();
            if (!id) continue;
            if (objectsMap.has(id)) {
              objectsMap.delete(id);
              room.dirty.deletes.add(id);
              room.dirty.upserts.delete(id);
            }
          }
        }
      }, { source: 'ai-facilitator', userId, jobId });
    } finally {
      room.ydoc.off('update', capture);
    }

    if (!delta || delta.length === 0) return null;
    room.pendingUpdates.push(delta);
    scheduleFlush(room);
    const base64Delta = Buffer.from(delta).toString('base64');
    if (defaultBroadcast && room.sockets.size > 0) {
      defaultBroadcast(boardId, {
        type: 'yjs:update',
        update: base64Delta,
        originUserId: 'ai',
        aiJobId: jobId || undefined,
      });
    }
    return base64Delta;
  }

  /**
   * Resets incremental compaction counters on an active room after an external snapshot/compaction.
   *
   * @param {string} boardId
   * @param {number} nextSeq
   */
  function markRoomCompacted(boardId, nextSeq) {
    const room = rooms.get(boardId);
    if (!room) return false;
    const parsed = Number(nextSeq);
    if (Number.isFinite(parsed) && parsed >= room.seqNum) {
      room.seqNum = parsed;
    }
    room.pendingUpdates = [];
    room.updatesSinceCompact = 0;
    room.bytesSinceCompact = 0;
    return true;
  }

  /**
   * Replaces an active room's entire Y.Doc state during version restore and optionally broadcasts the delta live.
   *
   * @param {string} boardId
   * @param {Array<object>} objects
   * @param {{ name?: string, bgColor?: string }|null} [metaPatch]
   * @param {{ broadcast?: boolean }} [options]
   */
  function replaceRoomState(boardId, objects = [], metaPatch = null, { broadcast = true } = {}) {
    const room = rooms.get(boardId);
    if (!room) return null;

    let delta = null;
    const capture = (u, origin) => {
      if (origin?.source === 'rest-sync') {
        delta = u;
      }
    };
    room.ydoc.on('update', capture);
    try {
      room.ydoc.transact(() => {
        const objectsMap = room.ydoc.getMap('objects');
        const metaMap = room.ydoc.getMap('meta');
        const keepIds = new Set();

        if (Array.isArray(objects)) {
          for (const rawObj of objects) {
            const clean = sanitizeCrdtObject(boardId, rawObj?.id, rawObj);
            if (!clean) continue;
            keepIds.add(clean.id);
            let objMap = objectsMap.get(clean.id);
            if (!(objMap instanceof Y.Map)) {
              objMap = new Y.Map();
              objectsMap.set(clean.id, objMap);
            }
            writeObjectToYMap(objMap, clean);
          }
        }

        for (const existingId of [...objectsMap.keys()]) {
          if (!keepIds.has(existingId)) {
            objectsMap.delete(existingId);
          }
        }

        if (metaPatch) {
          if (metaPatch.name !== undefined) {
            const nextName = String(metaPatch.name || '').trim().slice(0, 120);
            if (nextName) {
              metaMap.set('name', nextName);
              room.lastOwnerName = nextName;
            }
          }
          if (metaPatch.bgColor !== undefined) {
            metaMap.set('bgColor', normalizeColor(metaPatch.bgColor, '#F8FAFC'));
          }
        }
      }, { source: 'rest-sync' });
    } finally {
      room.ydoc.off('update', capture);
    }

    // Restore already persisted atomically to MySQL; clear stale pending deltas/flushes
    room.dirty.upserts.clear();
    room.dirty.deletes.clear();
    room.dirty.metaKeys.clear();
    room.pendingUpdates = [];

    if (!delta || delta.length === 0) return null;
    const base64Delta = Buffer.from(delta).toString('base64');
    if (broadcast && defaultBroadcast && room.sockets.size > 0) {
      defaultBroadcast(boardId, {
        type: 'yjs:update',
        update: base64Delta,
        originUserId: 'restore',
      });
    }
    return base64Delta;
  }

  function broadcastSyncDelta(boardId, base64Delta, originUserId = 'restore') {
    const room = rooms.get(boardId);
    if (!room || !base64Delta || !defaultBroadcast || room.sockets.size === 0) return false;
    defaultBroadcast(boardId, {
      type: 'yjs:update',
      update: base64Delta,
      originUserId,
    });
    return true;
  }

  /**
   * Merges a CRDT delta arriving from another server instance via Redis pub/sub.
   * Uses origin `'redis-sync'` so this instance updates in-memory state and notifies
   * local sockets without double-writing MySQL or re-publishing to Redis.
   *
   * @param {string} boardId
   * @param {string} base64Update
   * @returns {boolean} True when applied to an active local room.
   */
  function applyRemotePubSubUpdate(boardId, base64Update) {
    const room = rooms.get(boardId);
    if (!room || typeof base64Update !== 'string' || !base64Update) return false;
    try {
      const bytes = Buffer.from(base64Update, 'base64');
      if (bytes.length === 0 || bytes.length > MAX_UPDATE_BYTES) return false;
      Y.applyUpdate(room.ydoc, new Uint8Array(bytes), { source: 'redis-sync' });
      room.cachedSyncState = null;
      return true;
    } catch {
      return false;
    }
  }

  function getRoomStats() {
    const boards = {};
    let totalConnections = 0;
    for (const [bId, room] of rooms.entries()) {
      boards[bId] = {
        connections: room.sockets.size,
        objects: room.ydoc.getMap('objects').size,
        dirtyUpserts: room.dirty.upserts.size,
        dirtyDeletes: room.dirty.deletes.size,
        seqNum: room.seqNum,
        updatesSinceCompact: room.updatesSinceCompact,
      };
      totalConnections += room.sockets.size;
    }
    return { roomCount: rooms.size, totalConnections, boards };
  }

  function getRoomObjectsSnapshot(boardId) {
    const room = rooms.get(boardId);
    if (!room) return [];
    const objectsMap = room.ydoc.getMap('objects');
    const out = [];
    for (const [id, entry] of objectsMap.entries()) {
      const obj = entry instanceof Y.Map ? entry.toJSON() : entry;
      if (obj) out.push({ id, ...obj });
    }
    return out;
  }

  async function shutdown() {
    const ids = [...rooms.keys()];
    for (const boardId of ids) {
      const room = rooms.get(boardId);
      if (!room) continue;
      if (room.flushTimer) {
        clearTimeout(room.flushTimer);
        room.flushTimer = null;
      }
      if (room.evictTimer) {
        clearTimeout(room.evictTimer);
        room.evictTimer = null;
      }
      try {
        await flushRoom(boardId);
      } catch (err) {
        console.error(`Shutdown flush failed for ${boardId}:`, err.message);
      }
      room.ydoc.destroy();
      rooms.delete(boardId);
    }
  }

  return {
    acquireRoom,
    addSocketToRoom,
    releaseRoomSocket,
    flushRoom,
    getEncodedSyncState,
    applyClientUpdate,
    applyRestMutation,
    applyAiMutation,
    applyRemotePubSubUpdate,
    markRoomCompacted,
    replaceRoomState,
    broadcastSyncDelta,
    broadcastBoardEvent,
    setBroadcastHandler,
    setAccessChangeHandler,
    setUserNotifyHandler,
    notifyAccessChange,
    notifyUser,
    getRoomStats,
    getRoomObjectsSnapshot,
    shutdown,
  };
}

export const defaultRoomManager = createRoomManager();
