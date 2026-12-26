/**
 * Lazy per-board Y.Doc room lifecycle manager.
 * Enforces server-side RBAC on CRDT mutations, debounces MySQL persistence,
 * broadcasts REST mutations into active rooms, and evicts idle rooms cleanly to save RAM.
 * @module modules/realtime/realtime.rooms
 */
import * as Y from 'yjs';
import { hasBoardRole } from '../../utils/crypto.js';
import { normalizeColor } from '../../utils/validation.js';
import {
  flushDirtyRoomToDb,
  sanitizeCrdtObject,
  seedRoomDocFromDb,
  writeObjectToYMap,
} from './realtime.sync.js';

const MAX_UPDATE_BYTES = 200 * 1024;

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

  function setBroadcastHandler(fn) {
    defaultBroadcast = typeof fn === 'function' ? fn : null;
  }

  function setAccessChangeHandler(fn) {
    defaultAccessChange = typeof fn === 'function' ? fn : null;
  }

  function notifyAccessChange(boardId, userId, nextRole) {
    if (!defaultAccessChange || !boardId || !userId) return 0;
    return defaultAccessChange(boardId, userId, nextRole);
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

  function scheduleEviction(room) {
    if (room.evictTimer) clearTimeout(room.evictTimer);
    room.evictTimer = setTimeout(() => {
      room.evictTimer = null;
      const cur = rooms.get(room.boardId);
      if (!cur || cur.sockets.size > 0) return;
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
      const src = tr?.origin?.source;
      if (src !== 'ws') return;

      for (const ev of events) {
        if (ev.target === objectsMap) {
          for (const [objId, change] of ev.changes.keys.entries()) {
            if (change.action === 'delete') {
              room.dirty.deletes.add(objId);
              room.dirty.upserts.delete(objId);
            } else {
              room.dirty.upserts.add(objId);
              room.dirty.deletes.delete(objId);
            }
          }
        } else if (ev.path && ev.path.length > 0) {
          const objId = String(ev.path[0]);
          if (objectsMap.has(objId)) {
            room.dirty.upserts.add(objId);
            room.dirty.deletes.delete(objId);
          }
        }
      }
      scheduleFlush(room);
    });

    metaMap.observe((ev, tr) => {
      const src = tr?.origin?.source;
      if (src === 'db-seed' || src === 'rest-sync' || src === 'server-guard') return;

      const actorRole = tr?.origin?.role;
      for (const key of ev.keysChanged) {
        if (key === 'name') {
          if (actorRole !== 'owner') {
            // Protect owner-only board rename privilege at the CRDT layer
            room.ydoc.transact(() => {
              metaMap.set('name', room.lastOwnerName);
            }, { source: 'server-guard' });
            continue;
          }
          room.lastOwnerName = String(metaMap.get('name') || '');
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
        flushTimer: null,
        evictTimer: null,
        loadingPromise: null,
        lastOwnerName: '',
        onBroadcast: null,
      };
      attachDocObservers(room);
      rooms.set(boardId, room);
      room.loadingPromise = seedRoomDocFromDb(boardId, ydoc)
        .then((seeded) => {
          room.lastOwnerName = seeded.name;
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

  async function flushRoom(boardId) {
    const room = rooms.get(boardId);
    if (!room) return { upserted: 0, deleted: 0, metaUpdated: 0 };
    return flushDirtyRoomToDb(boardId, room.ydoc, room.dirty);
  }

  function getEncodedSyncState(boardId) {
    const room = rooms.get(boardId);
    if (!room) return null;
    return Buffer.from(Y.encodeStateAsUpdate(room.ydoc)).toString('base64');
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
    const metaMap = room.ydoc.getMap('meta');
    const prevName = String(metaMap.get('name') || room.lastOwnerName || '');
    const capturedUpdates = [];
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
      return { ok: false, code: 'INVALID_UPDATE', error: 'Could not decode CRDT update' };
    } finally {
      room.ydoc.off('update', onDocUpdate);
    }

    // If a non-owner tried renaming meta.name, the server-guard reverted it inside Y.Doc.
    const revertedName = actorMeta.role !== 'owner' && String(metaMap.get('name') || '') === prevName && capturedUpdates.length > 1;
    const broadcastUpdate = capturedUpdates.length > 0
      ? Buffer.from(Y.mergeUpdates(capturedUpdates)).toString('base64')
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

  function getRoomStats() {
    const boards = {};
    let totalConnections = 0;
    for (const [bId, room] of rooms.entries()) {
      boards[bId] = {
        connections: room.sockets.size,
        objects: room.ydoc.getMap('objects').size,
        dirtyUpserts: room.dirty.upserts.size,
        dirtyDeletes: room.dirty.deletes.size,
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
    setBroadcastHandler,
    setAccessChangeHandler,
    notifyAccessChange,
    getRoomStats,
    getRoomObjectsSnapshot,
    shutdown,
  };
}

export const defaultRoomManager = createRoomManager();
