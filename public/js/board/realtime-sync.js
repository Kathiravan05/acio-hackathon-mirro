// Mirro board module: Yjs CRDT browser client, WebSocket delta sync, offline queue, and isolated per-user Undo/Redo
function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64) {
  const binary = atob(String(b64 || ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function generateLocalObjId() {
  const arr = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i += 1) arr[i] = Math.floor(Math.random() * 256);
  }
  return 'obj_' + Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

const CRDT_OBJECT_KEYS = [
  'id', 'boardId', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'rotation',
  'textColor', 'fontFamily', 'fontSize', 'isBold', 'isItalic', 'bgColor',
  'flipX', 'flipY', 'textAlign', 'textVAlign', 'zIndex',
];

const SPARSE_CLIENT_FIELDS = new Set([
  'rotation', 'textColor', 'fontFamily', 'fontSize', 'isBold', 'isItalic',
  'bgColor', 'flipX', 'flipY', 'textAlign', 'textVAlign', 'zIndex',
]);

function createRealtimeSyncClient(options = {}) {
  const YLib = options.YLib || (typeof Y !== 'undefined' ? Y : null);
  const LOCAL_ORIGIN = { source: 'local-user' };
  const REMOTE_ORIGIN = { source: 'remote' };
  const PERSISTED_ORIGIN = { source: 'persisted-offline' };

  let ydoc = null;
  let objectsMap = null;
  let metaMap = null;
  let undoManager = null;
  let ws = null;
  let active = false;
  let connected = false;
  let destroyed = false;
  let hasSyncedFromServer = false;
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let pingTimer = null;
  let pongTimer = null;
  let pendingUpdates = [];
  let inFlightUpdates = [];
  let preSyncObjectIds = new Set();
  let preSyncCreatedIds = new Set();
  let preSyncObjectFields = new Map();
  let preSyncDeletedIds = new Set();
  let preSyncMetaKeys = new Set();
  let offlinePatchObjects = new Map(); // objId -> Map<field, value>
  let offlinePatchCreatedIds = new Set();
  let offlinePatchDeletes = new Set();
  let offlinePatchMeta = new Map(); // metaKey -> value
  let nextClientSeq = 1;
  let listenersBound = false;
  let config = null;

  function isBrowserOffline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  function getOfflineQueueKey(boardId) {
    return boardId ? `mirro_offline_queue:${boardId}` : '';
  }

  function getOfflinePatchesKey(boardId) {
    return boardId ? `mirro_offline_patches:${boardId}` : '';
  }

  function clearOfflinePatchState() {
    offlinePatchObjects.clear();
    offlinePatchCreatedIds.clear();
    offlinePatchDeletes.clear();
    offlinePatchMeta.clear();
  }

  function persistOfflinePatches() {
    const key = getOfflinePatchesKey(config?.boardId);
    if (!key || typeof localStorage === 'undefined' || !localStorage) return;
    try {
      const hasAny = offlinePatchObjects.size > 0
        || offlinePatchDeletes.size > 0
        || offlinePatchMeta.size > 0;
      if (!hasAny) {
        localStorage.removeItem(key);
        return;
      }
      const objects = {};
      for (const [objId, fieldMap] of offlinePatchObjects.entries()) {
        objects[objId] = {
          isCreated: offlinePatchCreatedIds.has(objId),
          fields: Object.fromEntries(fieldMap.entries()),
        };
      }
      localStorage.setItem(key, JSON.stringify({
        objects,
        deletes: [...offlinePatchDeletes],
        meta: Object.fromEntries(offlinePatchMeta.entries()),
      }));
    } catch {
      // Ignore storage quota or restricted-context errors
    }
  }

  function loadPersistedOfflinePatches(boardId) {
    const key = getOfflinePatchesKey(boardId);
    if (!key || typeof localStorage === 'undefined' || !localStorage) return null;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function persistOfflineQueue() {
    const key = getOfflineQueueKey(config?.boardId);
    if (!key || typeof localStorage === 'undefined' || !localStorage) return;
    try {
      const combined = [
        ...inFlightUpdates.map((item) => item.update),
        ...pendingUpdates,
      ];
      if (combined.length === 0) {
        localStorage.removeItem(key);
        clearOfflinePatchState();
        localStorage.removeItem(getOfflinePatchesKey(config?.boardId));
        return;
      }
      const merged = combined.length === 1 ? combined[0] : YLib.mergeUpdates(combined);
      localStorage.setItem(key, uint8ToBase64(merged));
      persistOfflinePatches();
    } catch {
      // Ignore storage quota or restricted-context errors without breaking live editing
    }
  }

  function loadPersistedOfflineQueue(boardId) {
    const key = getOfflineQueueKey(boardId);
    if (!key || typeof localStorage === 'undefined' || !localStorage) return null;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const bytes = base64ToUint8(raw);
      return bytes.length > 0 ? bytes : null;
    } catch {
      return null;
    }
  }

  function clearPersistedOfflineQueue(boardId) {
    const key = getOfflineQueueKey(boardId);
    const patchKey = getOfflinePatchesKey(boardId);
    if (typeof localStorage === 'undefined' || !localStorage) return;
    try {
      if (key) localStorage.removeItem(key);
      if (patchKey) localStorage.removeItem(patchKey);
    } catch {
      // Ignore storage errors
    }
  }

  function emitStatus(status, label) {
    if (typeof config?.onStatusChange === 'function') {
      config.onStatusChange(status, label);
    }
  }

  function emitUndoState() {
    if (typeof config?.onUndoStateChange === 'function' && undoManager) {
      config.onUndoStateChange({
        canUndo: undoManager.undoStack.length > 0,
        canRedo: undoManager.redoStack.length > 0,
      });
    }
  }

  function normalizeClientObject(raw, boardId) {
    const type = raw?.type && DEFAULT_STYLE[raw.type] ? raw.type : 'sticky';
    const def = DEFAULT_STYLE[type];
    const wNum = Number(raw?.w);
    const hNum = Number(raw?.h);
    let w;
    let h;
    if (type === 'connector') {
      w = Number.isFinite(wNum) ? Math.max(-5000, Math.min(5000, Math.round(wNum))) : def.w;
      h = Number.isFinite(hNum) ? Math.max(-5000, Math.min(5000, Math.round(hNum))) : def.h;
    } else {
      const minW = type === 'text' ? 40 : type === 'halfcircle' ? 30 : 20;
      const minH = type === 'text' ? 24 : type === 'halfcircle' ? 20 : 20;
      w = Number.isFinite(wNum) ? Math.max(minW, Math.min(5000, Math.round(wNum))) : def.w;
      h = Number.isFinite(hNum) ? Math.max(minH, Math.min(5000, Math.round(hNum))) : def.h;
    }
    return {
      id: String(raw?.id || generateLocalObjId()),
      boardId: String(boardId || ''),
      type,
      x: Number.isFinite(Number(raw?.x)) ? Math.max(-100000, Math.min(100000, Math.round(Number(raw.x)))) : 80,
      y: Number.isFinite(Number(raw?.y)) ? Math.max(-100000, Math.min(100000, Math.round(Number(raw.y)))) : 80,
      w,
      h,
      text: String(raw?.text ?? def.text).slice(0, 5000),
      color: normalizeHex(raw?.color, def.color),
      rotation: type === 'connector' ? 0 : normalizeRotation(raw?.rotation),
      textColor: normalizeHex(raw?.textColor, def.textColor),
      fontFamily: raw?.fontFamily || def.fontFamily,
      fontSize: Math.max(0, Math.min(96, Math.round(Number(raw?.fontSize || 0)))),
      isBold: raw?.isBold !== undefined ? Boolean(raw.isBold) : Boolean(def.isBold),
      isItalic: raw?.isItalic !== undefined ? Boolean(raw.isItalic) : Boolean(def.isItalic),
      bgColor: raw?.bgColor ? normalizeHex(raw.bgColor, '') : '',
      flipX: Boolean(raw?.flipX),
      flipY: Boolean(raw?.flipY),
      textAlign: String(raw?.textAlign || ''),
      textVAlign: String(raw?.textVAlign || ''),
      zIndex: Math.max(-1000000, Math.min(1000000, Math.round(Number(raw?.zIndex || 0)))),
    };
  }

  function writeObjMap(objYMap, clean) {
    const def = typeof DEFAULT_STYLE !== 'undefined' && DEFAULT_STYLE ? DEFAULT_STYLE[clean.type] : null;
    for (const k of CRDT_OBJECT_KEYS) {
      const val = clean[k];
      if (!objYMap.has(k)) {
        if (k === 'id' || k === 'boardId') continue;
        if (def && SPARSE_CLIENT_FIELDS.has(k) && val === def[k]) continue;
      }
      if (objYMap.get(k) !== val) {
        objYMap.set(k, val);
      }
    }
  }

  function exportSnapshot() {
    if (!ydoc) return { objects: [], boardName: '', bgColor: '#F8FAFC' };
    const list = [];
    for (const [id, entry] of objectsMap.entries()) {
      const json = typeof entry?.toJSON === 'function' ? entry.toJSON() : entry;
      if (json && json.type) {
        list.push(normalizeClientObject({ ...json, id }, config?.boardId));
      }
    }
    return {
      objects: list,
      boardName: String(metaMap.get('name') || ''),
      bgColor: normalizeHex(metaMap.get('bgColor'), '#F8FAFC'),
    };
  }

  function requeueInFlight() {
    if (inFlightUpdates.length === 0) return;
    const unacked = inFlightUpdates.map((item) => item.update);
    inFlightUpdates = [];
    pendingUpdates = [...unacked, ...pendingUpdates];
    persistOfflineQueue();
  }

  function clearHeartbeatTimers() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (pongTimer) {
      clearTimeout(pongTimer);
      pongTimer = null;
    }
  }

  function closeSocketSilently() {
    clearHeartbeatTimers();
    if (!ws) return;
    const prev = ws;
    ws = null;
    prev.onopen = null;
    prev.onmessage = null;
    prev.onclose = null;
    prev.onerror = null;
    try {
      prev.close();
    } catch {
      // ignore close errors
    }
  }

  function flushPendingUpdates() {
    if (!ws || ws.readyState !== 1 || isBrowserOffline() || pendingUpdates.length === 0) return;
    const merged = pendingUpdates.length === 1 ? pendingUpdates[0] : YLib.mergeUpdates(pendingUpdates);
    pendingUpdates = [];
    const clientSeq = nextClientSeq++;
    inFlightUpdates.push({ clientSeq, update: merged });
    try {
      ws.send(JSON.stringify({ type: 'yjs:update', update: uint8ToBase64(merged), clientSeq }));
    } catch {
      inFlightUpdates.pop();
      pendingUpdates.unshift(merged);
      requeueInFlight();
      closeSocketSilently();
      scheduleReconnect();
    }
  }

  function buildWsUrl() {
    if (typeof config?.wsUrl === 'string' && config.wsUrl) return config.wsUrl;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/boards/${encodeURIComponent(config.boardId)}?token=${encodeURIComponent(config.token)}`;
  }

  function scheduleReconnect() {
    if (destroyed) return;
    if (isBrowserOffline()) {
      connected = false;
      requeueInFlight();
      closeSocketSilently();
      emitStatus('offline', 'Offline');
      return;
    }
    if (reconnectTimer) return;
    reconnectAttempts += 1;
    const delay = Math.min(10000, 1000 * Math.pow(2, Math.min(4, reconnectAttempts - 1)));
    emitStatus('reconnecting', 'Reconnecting...');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectSocket();
    }, delay);
  }

  function handleBrowserOffline() {
    if (destroyed || !config) return;
    connected = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    requeueInFlight();
    closeSocketSilently();
    emitStatus('offline', 'Offline');
  }

  function handleBrowserOnline() {
    if (destroyed || !config) return;
    if (isBrowserOffline()) return;
    reconnectAttempts = 0;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws && ws.readyState === 1) {
      flushPendingUpdates();
      emitStatus('live', 'Live');
      return;
    }
    emitStatus('connecting', 'Reconnecting...');
    connectSocket();
  }

  function bindNetworkListeners() {
    if (listenersBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('offline', handleBrowserOffline);
    window.addEventListener('online', handleBrowserOnline);
    listenersBound = true;
  }

  function unbindNetworkListeners() {
    if (!listenersBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return;
    window.removeEventListener('offline', handleBrowserOffline);
    window.removeEventListener('online', handleBrowserOnline);
    listenersBound = false;
  }

  function startHeartbeat() {
    clearHeartbeatTimers();
    const intervalMs = Number(config?.pingIntervalMs) > 0 ? Number(config.pingIntervalMs) : 10000;
    const pongTimeoutMs = Number(config?.pongTimeoutMs) > 0 ? Number(config.pongTimeoutMs) : 4000;
    pingTimer = setInterval(() => {
      if (!ws || ws.readyState !== 1) return;
      if (isBrowserOffline()) {
        handleBrowserOffline();
        return;
      }
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        connected = false;
        requeueInFlight();
        closeSocketSilently();
        scheduleReconnect();
        return;
      }
      if (!pongTimer) {
        pongTimer = setTimeout(() => {
          pongTimer = null;
          if (destroyed) return;
          connected = false;
          requeueInFlight();
          closeSocketSilently();
          scheduleReconnect();
        }, pongTimeoutMs);
      }
    }, intervalMs);
  }

  function connectSocket() {
    if (destroyed || !config?.boardId || !config?.token) return;
    if (isBrowserOffline()) {
      connected = false;
      emitStatus('offline', 'Offline');
      return;
    }
    const WsCtor = config.WebSocketCtor || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    if (!WsCtor) {
      emitStatus('offline', 'Offline');
      return;
    }

    closeSocketSilently();
    try {
      ws = new WsCtor(buildWsUrl());
    } catch {
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      if (isBrowserOffline()) {
        handleBrowserOffline();
        return;
      }
      connected = true;
      reconnectAttempts = 0;
      emitStatus('live', 'Live');
      if (hasSyncedFromServer) {
        flushPendingUpdates();
      }
      startHeartbeat();
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event?.data || ''));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'pong') {
        if (pongTimer) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }
        return;
      }

      if (msg.type === 'yjs:ack' && msg.clientSeq !== undefined) {
        inFlightUpdates = inFlightUpdates.filter((item) => item.clientSeq !== msg.clientSeq);
        persistOfflineQueue();
        return;
      }

      if (msg.type === 'yjs:sync' && msg.state) {
        active = true;
        const syncBytes = base64ToUint8(msg.state);
        const wasFirstSync = !hasSyncedFromServer;
        const hasPreSyncLocal = wasFirstSync
          && (preSyncObjectIds.size > 0 || preSyncDeletedIds.size > 0 || preSyncMetaKeys.size > 0);
        const canReplaceDoc = wasFirstSync
          && !hasPreSyncLocal
          && pendingUpdates.length === 0
          && inFlightUpdates.length === 0
          && (!undoManager || undoManager.undoStack.length === 0);

        if (hasPreSyncLocal) {
          // Capture local/persisted mutations made against the throwaway pre-sync doc, then replay field-level diffs onto server state
          const rebasedObjects = [];
          for (const objId of preSyncObjectIds) {
            const entry = objectsMap.get(objId);
            const json = entry && typeof entry.toJSON === 'function' ? entry.toJSON() : entry;
            if (json && json.type) {
              const fieldsSet = preSyncObjectFields.get(objId);
              rebasedObjects.push({
                id: objId,
                isCreated: preSyncCreatedIds.has(objId),
                fields: fieldsSet ? [...fieldsSet] : null,
                clean: normalizeClientObject({ ...json, id: objId }, config?.boardId),
              });
            }
          }
          const rebasedDeletes = [...preSyncDeletedIds];
          const rebasedMeta = [];
          for (const k of preSyncMetaKeys) {
            if (metaMap.has(k)) {
              rebasedMeta.push([k, metaMap.get(k)]);
            }
          }
          preSyncObjectIds.clear();
          preSyncCreatedIds.clear();
          preSyncObjectFields.clear();
          preSyncDeletedIds.clear();
          preSyncMetaKeys.clear();
          pendingUpdates = [];
          inFlightUpdates = [];

          hasSyncedFromServer = true;
          const freshDoc = new YLib.Doc();
          YLib.applyUpdate(freshDoc, syncBytes, REMOTE_ORIGIN);
          bindDoc(freshDoc);

          freshDoc.transact(() => {
            for (const item of rebasedObjects) {
              const { id, isCreated, fields, clean } = item;
              let targetMap = objectsMap.get(id);
              if (!(targetMap instanceof YLib.Map) || isCreated || !fields || fields.length === 0) {
                if (!(targetMap instanceof YLib.Map)) {
                  targetMap = new YLib.Map();
                  objectsMap.set(id, targetMap);
                }
                writeObjMap(targetMap, clean);
              } else {
                for (const key of fields) {
                  if (key === 'id' || key === 'boardId') continue;
                  if (Object.prototype.hasOwnProperty.call(clean, key) && targetMap.get(key) !== clean[key]) {
                    targetMap.set(key, clean[key]);
                  }
                }
              }
            }
            for (const delId of rebasedDeletes) {
              if (objectsMap.has(delId)) {
                objectsMap.delete(delId);
              }
            }
            for (const [k, v] of rebasedMeta) {
              metaMap.set(k, v);
            }
          }, LOCAL_ORIGIN);
          persistOfflineQueue();
        } else if (canReplaceDoc) {
          hasSyncedFromServer = true;
          // Replace pre-sync doc so all clients share exact server Y.Map identities and zero clock gaps
          const freshDoc = new YLib.Doc();
          YLib.applyUpdate(freshDoc, syncBytes, REMOTE_ORIGIN);
          bindDoc(freshDoc);
          if (pendingUpdates.length > 0) {
            flushPendingUpdates();
          }
        } else {
          hasSyncedFromServer = true;
          YLib.applyUpdate(ydoc, syncBytes, REMOTE_ORIGIN);
          if (pendingUpdates.length > 0) {
            flushPendingUpdates();
          }
        }
        if (typeof config?.onStateApplied === 'function') {
          config.onStateApplied(exportSnapshot(), { isInitialSync: true });
        }
        emitUndoState();
        return;
      }

      if (msg.type === 'yjs:update' && msg.update) {
        YLib.applyUpdate(ydoc, base64ToUint8(msg.update), REMOTE_ORIGIN);
        if (typeof config?.onStateApplied === 'function') {
          config.onStateApplied(exportSnapshot(), { isInitialSync: false, originUserId: msg.originUserId });
        }
        return;
      }

      if (msg.type === 'ws:error') {
        if (typeof config?.onError === 'function') {
          config.onError(msg.error || 'Real-time sync warning', msg.code);
        }
        return;
      }

      if (msg.type.startsWith('access:') && typeof config?.onAccessChange === 'function') {
        config.onAccessChange(msg);
        return;
      }

      if (msg.type.startsWith('presence:') && typeof config?.onPresenceMessage === 'function') {
        config.onPresenceMessage(msg);
        return;
      }

      if (msg.type.startsWith('comment:') && typeof config?.onCommentEvent === 'function') {
        config.onCommentEvent(msg);
        return;
      }

      if (msg.type.startsWith('ai:') && typeof config?.onAiEvent === 'function') {
        config.onAiEvent(msg);
        return;
      }

      if (msg.type.startsWith('notification:') && typeof config?.onNotification === 'function') {
        config.onNotification(msg);
      }
    };

    ws.onclose = (event) => {
      connected = false;
      clearHeartbeatTimers();
      requeueInFlight();
      if (event?.code === 4003) {
        clearPersistedOfflineQueue(config?.boardId);
        destroyed = true;
        active = false;
        emitStatus('offline', 'Access removed');
        return;
      }
      if (!destroyed) {
        scheduleReconnect();
      }
    };

    ws.onerror = () => {
      // onclose triggers reconnect cleanly
    };
  }

  function bindDoc(nextDoc) {
    if (undoManager) {
      undoManager.destroy();
      undoManager = null;
    }
    if (ydoc) {
      ydoc.destroy();
      ydoc = null;
    }

    ydoc = nextDoc;
    objectsMap = ydoc.getMap('objects');
    metaMap = ydoc.getMap('meta');

    objectsMap.observeDeep((events, tr) => {
      const org = tr?.origin;
      if (org !== LOCAL_ORIGIN && org !== PERSISTED_ORIGIN && (!undoManager || org !== undoManager)) return;
      const trackPreSync = !hasSyncedFromServer;
      for (const ev of events) {
        if (ev.target === objectsMap && ev.changes?.keys) {
          for (const [key, change] of ev.changes.keys.entries()) {
            const objId = String(key);
            if (change.action === 'delete') {
              offlinePatchDeletes.add(objId);
              offlinePatchObjects.delete(objId);
              offlinePatchCreatedIds.delete(objId);
              if (trackPreSync) {
                preSyncDeletedIds.add(objId);
                preSyncObjectIds.delete(objId);
                preSyncCreatedIds.delete(objId);
                preSyncObjectFields.delete(objId);
              }
            } else {
              offlinePatchDeletes.delete(objId);
              const entry = objectsMap.get(objId);
              const json = entry && typeof entry.toJSON === 'function' ? entry.toJSON() : entry;
              if (json && typeof json === 'object') {
                let fieldMap = offlinePatchObjects.get(objId);
                if (!fieldMap) {
                  fieldMap = new Map();
                  offlinePatchObjects.set(objId, fieldMap);
                }
                for (const [fk, fv] of Object.entries(json)) {
                  fieldMap.set(fk, fv);
                }
              }
              if (change.action === 'add') {
                offlinePatchCreatedIds.add(objId);
              }
              if (trackPreSync) {
                preSyncObjectIds.add(objId);
                preSyncDeletedIds.delete(objId);
                if (change.action === 'add') {
                  preSyncCreatedIds.add(objId);
                }
              }
            }
          }
        } else if (ev.path && ev.path.length > 0) {
          const objId = String(ev.path[0]);
          const entry = objectsMap.get(objId);
          if (entry && ev.changes?.keys) {
            offlinePatchDeletes.delete(objId);
            let fieldMap = offlinePatchObjects.get(objId);
            if (!fieldMap) {
              fieldMap = new Map();
              offlinePatchObjects.set(objId, fieldMap);
            }
            let fieldSet = null;
            if (trackPreSync) {
              preSyncObjectIds.add(objId);
              preSyncDeletedIds.delete(objId);
              fieldSet = preSyncObjectFields.get(objId);
              if (!fieldSet) {
                fieldSet = new Set();
                preSyncObjectFields.set(objId, fieldSet);
              }
            }
            for (const fieldKey of ev.changes.keys.keys()) {
              const fk = String(fieldKey);
              const val = typeof entry.get === 'function' ? entry.get(fk) : entry[fk];
              fieldMap.set(fk, val);
              if (fieldSet) fieldSet.add(fk);
            }
          }
        }
      }
    });

    metaMap.observe((ev, tr) => {
      const org = tr?.origin;
      if (org !== LOCAL_ORIGIN && org !== PERSISTED_ORIGIN && (!undoManager || org !== undoManager)) return;
      for (const key of ev.keysChanged) {
        const mk = String(key);
        offlinePatchMeta.set(mk, metaMap.get(mk));
        if (!hasSyncedFromServer) {
          preSyncMetaKeys.add(mk);
        }
      }
    });

    undoManager = new YLib.UndoManager([objectsMap, metaMap], {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
      captureTimeout: 0,
    });

    undoManager.on('stack-item-added', () => {
      if (undoManager.undoStack.length > 50) {
        undoManager.undoStack.shift();
      }
      emitUndoState();
    });
    undoManager.on('stack-item-popped', emitUndoState);

    ydoc.on('update', (update, origin) => {
      if (origin !== LOCAL_ORIGIN && origin !== undoManager) return;
      if (hasSyncedFromServer && ws && ws.readyState === 1 && !isBrowserOffline()) {
        const clientSeq = nextClientSeq++;
        inFlightUpdates.push({ clientSeq, update });
        persistOfflineQueue();
        try {
          ws.send(JSON.stringify({ type: 'yjs:update', update: uint8ToBase64(update), clientSeq }));
        } catch {
          inFlightUpdates.pop();
          pendingUpdates.push(update);
          connected = false;
          requeueInFlight();
          closeSocketSilently();
          scheduleReconnect();
        }
      } else {
        pendingUpdates.push(update);
        persistOfflineQueue();
        if (isBrowserOffline()) {
          connected = false;
          requeueInFlight();
          closeSocketSilently();
          emitStatus('offline', 'Offline');
        }
      }
      if (typeof config?.onStateApplied === 'function') {
        config.onStateApplied(exportSnapshot(), { isInitialSync: false, local: true });
      }
      emitUndoState();
    });
  }

  function init(opts) {
    if (!YLib) {
      throw new Error('Yjs runtime library failed to load');
    }
    destroy();
    destroyed = false;
    hasSyncedFromServer = false;
    config = opts;

    const initialDoc = new YLib.Doc();
    // Seed pre-sync state via a throwaway doc so this client's own Lamport clock stays at 0
    if (Array.isArray(opts.initialObjects) || opts.boardName || opts.boardBgColor) {
      const seedDoc = new YLib.Doc();
      const seedObjects = seedDoc.getMap('objects');
      const seedMeta = seedDoc.getMap('meta');
      seedDoc.transact(() => {
        if (opts.boardName) seedMeta.set('name', String(opts.boardName));
        if (opts.boardBgColor) seedMeta.set('bgColor', normalizeHex(opts.boardBgColor, '#F8FAFC'));
        for (const obj of opts.initialObjects || []) {
          const clean = normalizeClientObject(obj, opts.boardId);
          const m = new YLib.Map();
          seedObjects.set(clean.id, m);
          writeObjMap(m, clean);
        }
      });
      YLib.applyUpdate(initialDoc, YLib.encodeStateAsUpdate(seedDoc), REMOTE_ORIGIN);
      seedDoc.destroy();
    }

    bindDoc(initialDoc);

    const persistedBytes = loadPersistedOfflineQueue(opts.boardId);
    if (persistedBytes) {
      // Restore offline edits queued prior to a page reload so they render immediately and merge on reconnect
      try {
        YLib.applyUpdate(initialDoc, persistedBytes, PERSISTED_ORIGIN);
        pendingUpdates.push(persistedBytes);
      } catch {
        clearPersistedOfflineQueue(opts.boardId);
      }
    }

    const persistedPatches = loadPersistedOfflinePatches(opts.boardId);
    if (persistedPatches) {
      initialDoc.transact(() => {
        if (persistedPatches.objects && typeof persistedPatches.objects === 'object') {
          for (const [objId, entry] of Object.entries(persistedPatches.objects)) {
            if (!entry || typeof entry !== 'object' || !entry.fields || typeof entry.fields !== 'object') continue;
            let targetMap = objectsMap.get(objId);
            if (entry.isCreated || !(targetMap instanceof YLib.Map)) {
              const clean = normalizeClientObject({ ...entry.fields, id: objId }, opts.boardId);
              if (!(targetMap instanceof YLib.Map)) {
                targetMap = new YLib.Map();
                objectsMap.set(objId, targetMap);
              }
              writeObjMap(targetMap, clean);
              preSyncCreatedIds.add(objId);
              offlinePatchCreatedIds.add(objId);
            } else {
              for (const [fk, fv] of Object.entries(entry.fields)) {
                if (fk === 'id' || fk === 'boardId') continue;
                targetMap.set(fk, fv);
              }
            }
          }
        }
        if (Array.isArray(persistedPatches.deletes)) {
          for (const delId of persistedPatches.deletes) {
            if (typeof delId === 'string' && objectsMap.has(delId)) {
              objectsMap.delete(delId);
            }
            preSyncDeletedIds.add(String(delId));
            offlinePatchDeletes.add(String(delId));
          }
        }
        if (persistedPatches.meta && typeof persistedPatches.meta === 'object') {
          for (const [mk, mv] of Object.entries(persistedPatches.meta)) {
            metaMap.set(mk, mv);
          }
        }
      }, PERSISTED_ORIGIN);
    }

    active = true;
    bindNetworkListeners();
    emitStatus(isBrowserOffline() ? 'offline' : 'connecting', isBrowserOffline() ? 'Offline' : 'Connecting...');
    emitUndoState();
    connectSocket();
  }

  function nextZIndex() {
    let maxZ = -1;
    for (const entry of objectsMap.values()) {
      const z = Number(typeof entry?.get === 'function' ? entry.get('zIndex') : entry?.zIndex || 0);
      if (z > maxZ) maxZ = z;
    }
    return maxZ + 1;
  }

  function createObject(payload) {
    if (!ydoc) throw new Error('Realtime board not initialized');
    const clean = normalizeClientObject(
      {
        ...payload,
        id: payload?.id || generateLocalObjId(),
        zIndex: payload?.zIndex !== undefined ? payload.zIndex : nextZIndex(),
      },
      config.boardId,
    );
    ydoc.transact(() => {
      const m = new YLib.Map();
      objectsMap.set(clean.id, m);
      writeObjMap(m, clean);
    }, LOCAL_ORIGIN);
    undoManager?.stopCapturing();
    return clean;
  }

  function patchObject(id, patch) {
    if (!ydoc) throw new Error('Realtime board not initialized');
    const entry = objectsMap.get(id);
    if (!entry) return null;
    const prev = typeof entry.toJSON === 'function' ? entry.toJSON() : entry;
    const merged = normalizeClientObject({ ...prev, ...patch, id }, config.boardId);
    ydoc.transact(() => {
      writeObjMap(entry, merged);
    }, LOCAL_ORIGIN);
    undoManager?.stopCapturing();
    return merged;
  }

  function batchMutate({ updates = [], deleteIds = [] } = {}) {
    if (!ydoc) throw new Error('Realtime board not initialized');
    ydoc.transact(() => {
      for (const item of updates) {
        const id = String(item?.id || '').trim();
        if (!id) continue;
        const entry = objectsMap.get(id);
        if (!entry) continue;
        const prev = typeof entry.toJSON === 'function' ? entry.toJSON() : entry;
        const merged = normalizeClientObject({ ...prev, ...item, id }, config.boardId);
        writeObjMap(entry, merged);
      }
      for (const delId of deleteIds) {
        if (objectsMap.has(delId)) {
          objectsMap.delete(delId);
        }
      }
    }, LOCAL_ORIGIN);
    undoManager?.stopCapturing();
    return { ok: true };
  }

  function setBoardBackground(bgColor) {
    if (!ydoc) throw new Error('Realtime board not initialized');
    const clean = normalizeHex(bgColor, '#F8FAFC');
    ydoc.transact(() => {
      metaMap.set('bgColor', clean);
    }, LOCAL_ORIGIN);
    undoManager?.stopCapturing();
    return { ok: true, bgColor: clean };
  }

  function undo() {
    if (!undoManager || undoManager.undoStack.length === 0) return false;
    undoManager.undo();
    emitUndoState();
    return true;
  }

  function redo() {
    if (!undoManager || undoManager.redoStack.length === 0) return false;
    undoManager.redo();
    emitUndoState();
    return true;
  }

  function sendJson(payload) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function destroy() {
    destroyed = true;
    connected = false;
    active = false;
    hasSyncedFromServer = false;
    unbindNetworkListeners();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    closeSocketSilently();
    if (undoManager) {
      undoManager.destroy();
      undoManager = null;
    }
    if (ydoc) {
      ydoc.destroy();
      ydoc = null;
    }
    pendingUpdates = [];
    inFlightUpdates = [];
    preSyncObjectIds.clear();
    preSyncCreatedIds.clear();
    preSyncObjectFields.clear();
    preSyncDeletedIds.clear();
    preSyncMetaKeys.clear();
    clearOfflinePatchState();
    objectsMap = null;
    metaMap = null;
  }

  function sendCursor(cursor) {
    if (!cursor) {
      return sendJson({ type: 'presence:cursor', cursor: null });
    }
    const x = Number(cursor.x);
    const y = Number(cursor.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    return sendJson({
      type: 'presence:cursor',
      cursor: {
        x: Math.max(-100000, Math.min(100000, Math.round(x))),
        y: Math.max(-100000, Math.min(100000, Math.round(y))),
      },
      tool: cursor.tool ? String(cursor.tool).slice(0, 24) : undefined,
    });
  }

  function sendSelection(selectedIdsInput, editingIdInput) {
    const cleanIds = [];
    if (Array.isArray(selectedIdsInput)) {
      for (const raw of selectedIdsInput) {
        if (typeof raw === 'string' && raw.trim()) {
          cleanIds.push(raw.trim().slice(0, 80));
          if (cleanIds.length >= 50) break;
        }
      }
    }
    const cleanEdit = typeof editingIdInput === 'string' && editingIdInput.trim()
      ? editingIdInput.trim().slice(0, 80)
      : null;
    return sendJson({
      type: 'presence:selection',
      selectedIds: cleanIds,
      editingId: cleanEdit,
    });
  }

  function sendTransform(patchesInput) {
    const cleanPatches = [];
    if (Array.isArray(patchesInput)) {
      for (const p of patchesInput) {
        if (!p || typeof p.id !== 'string' || !p.id.trim()) continue;
        const x = Number(p.x);
        const y = Number(p.y);
        const w = Number(p.w);
        const h = Number(p.h);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
          continue;
        }
        const rotNum = Number(p.rotation);
        const rotation = Number.isFinite(rotNum) ? (((Math.round(rotNum) % 360) + 360) % 360) : 0;
        cleanPatches.push({
          id: p.id.trim().slice(0, 80),
          x: Math.max(-100000, Math.min(100000, Math.round(x))),
          y: Math.max(-100000, Math.min(100000, Math.round(y))),
          w: Math.max(-100000, Math.min(100000, Math.round(w))),
          h: Math.max(-100000, Math.min(100000, Math.round(h))),
          rotation,
        });
        if (cleanPatches.length >= 50) break;
      }
    }
    return sendJson({
      type: 'presence:transform',
      patches: cleanPatches,
    });
  }

  return {
    init,
    destroy,
    isActive: () => active,
    isConnected: () => connected,
    getPendingCount: () => pendingUpdates.length,
    getInFlightCount: () => inFlightUpdates.length,
    getUndoState: () => ({
      canUndo: Boolean(undoManager && undoManager.undoStack.length > 0),
      canRedo: Boolean(undoManager && undoManager.redoStack.length > 0),
    }),
    getSnapshot: exportSnapshot,
    createObject,
    patchObject,
    batchMutate,
    setBoardBackground,
    undo,
    redo,
    sendJson,
    sendCursor,
    sendSelection,
    sendTransform,
  };
}

const realtimeSync = createRealtimeSyncClient();
