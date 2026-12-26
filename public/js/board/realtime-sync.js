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

function createRealtimeSyncClient(options = {}) {
  const YLib = options.YLib || (typeof Y !== 'undefined' ? Y : null);
  const LOCAL_ORIGIN = { source: 'local-user' };
  const REMOTE_ORIGIN = { source: 'remote' };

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
  let nextClientSeq = 1;
  let listenersBound = false;
  let config = null;

  function isBrowserOffline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  function getOfflineQueueKey(boardId) {
    return boardId ? `mirro_offline_queue:${boardId}` : '';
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
        return;
      }
      const merged = combined.length === 1 ? combined[0] : YLib.mergeUpdates(combined);
      localStorage.setItem(key, uint8ToBase64(merged));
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
    if (!key || typeof localStorage === 'undefined' || !localStorage) return;
    try {
      localStorage.removeItem(key);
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
    for (const k of CRDT_OBJECT_KEYS) {
      if (objYMap.get(k) !== clean[k]) {
        objYMap.set(k, clean[k]);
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
      flushPendingUpdates();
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
        const canReplaceDoc = !hasSyncedFromServer
          && pendingUpdates.length === 0
          && inFlightUpdates.length === 0
          && (!undoManager || undoManager.undoStack.length === 0);
        hasSyncedFromServer = true;
        if (canReplaceDoc) {
          // Replace pre-sync doc so all clients share exact server Y.Map identities and zero clock gaps
          const freshDoc = new YLib.Doc();
          YLib.applyUpdate(freshDoc, syncBytes, REMOTE_ORIGIN);
          bindDoc(freshDoc);
        } else {
          YLib.applyUpdate(ydoc, syncBytes, REMOTE_ORIGIN);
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
      if (ws && ws.readyState === 1 && !isBrowserOffline()) {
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

    const persistedBytes = loadPersistedOfflineQueue(opts.boardId);
    if (persistedBytes) {
      // Restore offline edits queued prior to a page reload so they render immediately and merge on reconnect
      try {
        YLib.applyUpdate(initialDoc, persistedBytes, REMOTE_ORIGIN);
        pendingUpdates.push(persistedBytes);
      } catch {
        clearPersistedOfflineQueue(opts.boardId);
      }
    }

    bindDoc(initialDoc);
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
