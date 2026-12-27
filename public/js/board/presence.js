// Mirro board module: live collaborator presence avatars, throttled cursor emit, and remote Canvas 2D cursors
const PRESENCE_STALE_MS = 15000;
const PRESENCE_CURSOR_THROTTLE_MS = 35;
const PRESENCE_TRANSFORM_THROTTLE_MS = 32;
const MAX_VISIBLE_AVATARS = 4;

const presencePeers = new Map();
let selfConnectionId = null;
let lastPresenceSendAt = 0;
let lastTransformSendAt = 0;
let lastSentCursorKey = '';
let lastSentSelectionKey = '';
let lastSentTransformKey = '';
let hasActiveTransformSent = false;

function getCollaboratorInitials(name) {
  const parts = String(name || 'User').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function normalizeSelectedIdList(rawIds, editingId = null) {
  const set = new Set();
  if (Array.isArray(rawIds)) {
    for (const item of rawIds) {
      if (typeof item === 'string' && item.trim()) {
        set.add(item.trim().slice(0, 80));
        if (set.size >= 50) break;
      }
    }
  }
  const cleanEdit = typeof editingId === 'string' && editingId.trim() ? editingId.trim().slice(0, 80) : null;
  if (cleanEdit && !set.has(cleanEdit) && set.size < 50) {
    set.add(cleanEdit);
  }
  return { selectedIds: [...set], editingId: cleanEdit };
}

function normalizeTransformList(rawPatches) {
  const clean = [];
  if (!Array.isArray(rawPatches)) return clean;
  const seen = new Set();
  for (const p of rawPatches) {
    if (!p || typeof p.id !== 'string' || !p.id.trim()) continue;
    const id = p.id.trim().slice(0, 80);
    if (seen.has(id)) continue;
    const x = Number(p.x);
    const y = Number(p.y);
    const w = Number(p.w);
    const h = Number(p.h);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
      continue;
    }
    const rotNum = Number(p.rotation);
    const rotation = Number.isFinite(rotNum) ? (((Math.round(rotNum) % 360) + 360) % 360) : 0;
    seen.add(id);
    clean.push({
      id,
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(w),
      h: Math.round(h),
      rotation,
    });
    if (clean.length >= 50) break;
  }
  return clean;
}

function createPresenceTrackerClient(options = {}) {
  const peers = options.peers || presencePeers;
  const nowFn = options.now || (() => Date.now());
  const onChange = options.onChange || null;
  let myConnectionId = null;

  function notify(shouldRender = true, rosterChanged = true) {
    if (typeof onChange === 'function') {
      onChange(peers, myConnectionId, shouldRender, rosterChanged);
    }
  }

  function setSelfConnectionId(connId) {
    myConnectionId = connId || null;
    if (myConnectionId && peers.has(myConnectionId)) {
      peers.delete(myConnectionId);
    }
  }

  function upsertPeer(user) {
    if (!user || !user.connectionId || user.connectionId === myConnectionId) return false;
    const sel = normalizeSelectedIdList(user.selectedIds, user.editingId);
    peers.set(user.connectionId, {
      connectionId: String(user.connectionId),
      userId: String(user.userId || ''),
      name: String(user.name || 'Collaborator'),
      color: normalizeHex(user.color, '#2563EB'),
      role: String(user.role || 'viewer'),
      tool: String(user.tool || 'select'),
      cursor: user.cursor && Number.isFinite(Number(user.cursor.x)) && Number.isFinite(Number(user.cursor.y))
        ? { x: Number(user.cursor.x), y: Number(user.cursor.y) }
        : null,
      selectedIds: sel.selectedIds,
      editingId: sel.editingId,
      transforms: normalizeTransformList(user.transforms),
      lastActive: Number(user.lastActive || nowFn()),
    });
    return true;
  }

  function handleMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return false;

    if (msg.type === 'presence:state') {
      if (msg.selfConnectionId) {
        myConnectionId = msg.selfConnectionId;
      }
      peers.clear();
      for (const user of msg.users || []) {
        upsertPeer(user);
      }
      notify(true);
      return true;
    }

    if (msg.type === 'presence:join' && msg.user) {
      if (upsertPeer(msg.user)) {
        const hasRemoteVisual = Boolean(
          msg.user.editingId
          || (Array.isArray(msg.user.selectedIds) && msg.user.selectedIds.length > 0)
          || (Array.isArray(msg.user.transforms) && msg.user.transforms.length > 0)
        );
        notify(hasRemoteVisual);
      }
      return true;
    }

    if (msg.type === 'presence:leave' && msg.connectionId) {
      if (peers.delete(msg.connectionId)) {
        notify(true);
      }
      return true;
    }

    if (msg.type === 'presence:cursor' && msg.connectionId) {
      if (msg.connectionId === myConnectionId) return true;
      const existing = peers.get(msg.connectionId);
      if (!existing) return false;
      existing.cursor = msg.cursor && Number.isFinite(Number(msg.cursor.x)) && Number.isFinite(Number(msg.cursor.y))
        ? { x: Number(msg.cursor.x), y: Number(msg.cursor.y) }
        : null;
      if (msg.tool) existing.tool = String(msg.tool);
      existing.lastActive = Number(msg.updatedAt || nowFn());
      notify(true, false);
      return true;
    }

    if (msg.type === 'presence:selection' && msg.connectionId) {
      if (msg.connectionId === myConnectionId) return true;
      const existing = peers.get(msg.connectionId);
      if (!existing) return false;
      const sel = normalizeSelectedIdList(msg.selectedIds, msg.editingId);
      existing.selectedIds = sel.selectedIds;
      existing.editingId = sel.editingId;
      existing.lastActive = Number(msg.updatedAt || nowFn());
      notify(true, false);
      return true;
    }

    if (msg.type === 'presence:transform' && msg.connectionId) {
      if (msg.connectionId === myConnectionId) return true;
      const existing = peers.get(msg.connectionId);
      if (!existing) return false;
      existing.transforms = normalizeTransformList(msg.patches);
      existing.lastActive = Number(msg.updatedAt || nowFn());
      notify(true, false);
      return true;
    }

    if (msg.type === 'presence:role' && msg.userId && msg.role) {
      let changed = false;
      let clearedVisual = false;
      for (const peer of peers.values()) {
        if (peer.userId === msg.userId) {
          if (peer.role !== msg.role) {
            peer.role = String(msg.role);
            changed = true;
          }
          if (peer.role === 'viewer' && (peer.selectedIds.length > 0 || peer.editingId || (peer.transforms && peer.transforms.length > 0))) {
            peer.selectedIds = [];
            peer.editingId = null;
            peer.transforms = [];
            clearedVisual = true;
            changed = true;
          }
        }
      }
      if (changed) notify(clearedVisual);
      return true;
    }

    return false;
  }

  function getUniqueUsers() {
    const byUser = new Map();
    for (const peer of peers.values()) {
      const key = peer.userId || peer.connectionId;
      const prev = byUser.get(key);
      if (!prev || peer.lastActive > prev.lastActive) {
        byUser.set(key, peer);
      }
    }
    return [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function getVisibleCursors() {
    const cutoff = nowFn() - PRESENCE_STALE_MS;
    const active = [];
    for (const peer of peers.values()) {
      if (!peer.cursor) continue;
      if (peer.lastActive < cutoff) continue;
      active.push(peer);
    }
    return active;
  }

  function getRemoteSelections() {
    const byObject = new Map();
    for (const peer of peers.values()) {
      if (peer.role === 'viewer') continue;
      const objIds = Array.isArray(peer.selectedIds) ? peer.selectedIds : [];
      if (objIds.length === 0 && !peer.editingId) continue;
      const targets = new Set(objIds);
      if (peer.editingId) targets.add(peer.editingId);
      const userKey = peer.userId || peer.connectionId;
      for (const objId of targets) {
        let userMap = byObject.get(objId);
        if (!userMap) {
          userMap = new Map();
          byObject.set(objId, userMap);
        }
        const isEditing = peer.editingId === objId;
        const prev = userMap.get(userKey);
        if (!prev) {
          userMap.set(userKey, {
            userId: peer.userId,
            connectionId: peer.connectionId,
            name: peer.name,
            color: peer.color,
            isEditing,
          });
        } else if (isEditing && !prev.isEditing) {
          prev.isEditing = true;
        }
      }
    }

    const result = new Map();
    for (const [objId, userMap] of byObject.entries()) {
      const sorted = [...userMap.values()].sort((a, b) => {
        if (a.isEditing !== b.isEditing) return a.isEditing ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      result.set(objId, sorted);
    }
    return result;
  }

  function getRemoteTransforms() {
    const byObj = new Map();
    for (const peer of peers.values()) {
      if (peer.role === 'viewer') continue;
      const list = Array.isArray(peer.transforms) ? peer.transforms : [];
      if (list.length === 0) continue;
      for (const patch of list) {
        const prev = byObj.get(patch.id);
        if (!prev || peer.lastActive >= prev.updatedAt) {
          byObj.set(patch.id, {
            id: patch.id,
            x: patch.x,
            y: patch.y,
            w: patch.w,
            h: patch.h,
            rotation: patch.rotation,
            updatedAt: peer.lastActive,
          });
        }
      }
    }
    return byObj;
  }

  function reset() {
    myConnectionId = null;
    peers.clear();
    notify(true);
  }

  return {
    setSelfConnectionId,
    handleMessage,
    getUniqueUsers,
    getVisibleCursors,
    getRemoteSelections,
    getRemoteTransforms,
    getPeerCount: () => peers.size,
    reset,
  };
}

function renderPresenceAvatars() {
  if (typeof presenceStack === 'undefined' || !presenceStack) return;
  const users = boardPresence.getUniqueUsers();
  presenceStack.innerHTML = '';

  if (users.length === 0) {
    presenceStack.hidden = true;
    return;
  }

  presenceStack.hidden = false;
  const visible = users.slice(0, MAX_VISIBLE_AVATARS);
  for (const u of visible) {
    const el = document.createElement('span');
    el.className = 'presence-avatar';
    el.style.backgroundColor = normalizeHex(u.color, '#2563EB');
    el.textContent = getCollaboratorInitials(u.name);
    el.title = `${u.name} (${u.role})`;
    el.setAttribute('aria-label', `${u.name} (${u.role})`);
    presenceStack.appendChild(el);
  }

  const overflow = users.length - visible.length;
  if (overflow > 0) {
    const moreEl = document.createElement('span');
    moreEl.className = 'presence-avatar presence-more';
    moreEl.textContent = `+${overflow}`;
    moreEl.title = users.slice(MAX_VISIBLE_AVATARS).map((u) => `${u.name} (${u.role})`).join(', ');
    presenceStack.appendChild(moreEl);
  }
}

const boardPresence = createPresenceTrackerClient({
  onChange: (_peers, _selfId, shouldRender, rosterChanged) => {
    if (rosterChanged !== false) {
      renderPresenceAvatars();
    }
    if (shouldRender && typeof scheduleRender === 'function') {
      scheduleRender();
    }
  },
});

function handleBoardPresenceMessage(msg) {
  if (msg?.type === 'presence:state' && msg.selfConnectionId) {
    selfConnectionId = msg.selfConnectionId;
    lastSentSelectionKey = '';
    lastSentTransformKey = '';
    hasActiveTransformSent = false;
  }
  boardPresence.handleMessage(msg);
  if (msg?.type === 'presence:state') {
    emitPresenceSelection();
  }
}

function emitPresenceCursor(worldX, worldY) {
  if (typeof realtimeSync === 'undefined' || !realtimeSync.isConnected()) return;
  const rx = Math.round(worldX);
  const ry = Math.round(worldY);
  const key = `${rx},${ry},${typeof activeTool === 'string' ? activeTool : 'select'}`;
  if (key === lastSentCursorKey) return;
  const now = Date.now();
  if (now - lastPresenceSendAt < PRESENCE_CURSOR_THROTTLE_MS) return;
  lastPresenceSendAt = now;
  lastSentCursorKey = key;
  realtimeSync.sendCursor({
    x: rx,
    y: ry,
    tool: typeof activeTool === 'string' ? activeTool : 'select',
  });
}

function emitPresenceSelection() {
  if (typeof realtimeSync === 'undefined' || !realtimeSync.isConnected() || typeof realtimeSync.sendSelection !== 'function') {
    lastSentSelectionKey = '';
    return;
  }
  const editable = typeof canEdit === 'boolean' ? canEdit : false;
  const rawEdit = editable && typeof editingId === 'string' && editingId ? editingId : null;
  const rawIds = editable && typeof selectedIds !== 'undefined' && selectedIds instanceof Set
    ? [...selectedIds]
    : [];
  const sel = normalizeSelectedIdList(rawIds, rawEdit);
  const sortedIds = [...sel.selectedIds].sort();
  const key = `${sel.editingId || ''}|${sortedIds.join(',')}`;
  if (key === lastSentSelectionKey) return;
  lastSentSelectionKey = key;
  realtimeSync.sendSelection(sortedIds, sel.editingId);
}

function emitPresenceTransform(targetObjects) {
  if (typeof realtimeSync === 'undefined' || !realtimeSync.isConnected() || typeof realtimeSync.sendTransform !== 'function') {
    return;
  }
  const editable = typeof canEdit === 'boolean' ? canEdit : false;
  if (!editable) return;
  const patches = normalizeTransformList(
    (Array.isArray(targetObjects) ? targetObjects : []).map((o) => ({
      id: o?.id,
      x: o?.x,
      y: o?.y,
      w: o?.w,
      h: o?.h,
      rotation: o?.rotation || 0,
    })),
  );
  if (patches.length === 0) {
    clearPresenceTransform();
    return;
  }
  const key = patches.map((p) => `${p.id}:${p.x},${p.y},${p.w},${p.h},${p.rotation}`).join('|');
  if (key === lastSentTransformKey) return;
  const now = Date.now();
  if (now - lastTransformSendAt < PRESENCE_TRANSFORM_THROTTLE_MS) return;
  lastTransformSendAt = now;
  lastSentTransformKey = key;
  hasActiveTransformSent = true;
  realtimeSync.sendTransform(patches);
}

function clearPresenceTransform() {
  lastSentTransformKey = '';
  lastTransformSendAt = 0;
  if (!hasActiveTransformSent) return;
  hasActiveTransformSent = false;
  if (typeof realtimeSync !== 'undefined' && realtimeSync.isConnected() && typeof realtimeSync.sendTransform === 'function') {
    realtimeSync.sendTransform([]);
  }
}

function getRemoteTransformMap() {
  return boardPresence.getRemoteTransforms();
}

function clearPresenceCursor() {
  lastSentCursorKey = '';
  if (typeof realtimeSync !== 'undefined' && realtimeSync.isConnected()) {
    realtimeSync.sendCursor(null);
  }
}

function resetBoardPresence() {
  selfConnectionId = null;
  lastSentCursorKey = '';
  lastSentSelectionKey = '';
  lastSentTransformKey = '';
  hasActiveTransformSent = false;
  lastPresenceSendAt = 0;
  lastTransformSendAt = 0;
  boardPresence.reset();
}

function traceRoundedPill(canvasCtx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  canvasCtx.beginPath();
  canvasCtx.moveTo(x + rad, y);
  canvasCtx.lineTo(x + w - rad, y);
  canvasCtx.quadraticCurveTo(x + w, y, x + w, y + rad);
  canvasCtx.lineTo(x + w, y + h - rad);
  canvasCtx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  canvasCtx.lineTo(x + rad, y + h);
  canvasCtx.quadraticCurveTo(x, y + h, x, y + h - rad);
  canvasCtx.lineTo(x, y + rad);
  canvasCtx.quadraticCurveTo(x, y, x + rad, y);
  canvasCtx.closePath();
}

function drawRemoteSelections(canvasCtx, visibleObjects) {
  const remoteByObj = boardPresence.getRemoteSelections();
  if (remoteByObj.size === 0) return;

  const list = Array.isArray(visibleObjects)
    ? visibleObjects
    : (typeof objects !== 'undefined' ? objects : []);
  const safeZoom = Math.max(0.2, zoom);
  const pad = 3 / safeZoom;

  for (const obj of list) {
    const actors = remoteByObj.get(obj.id);
    if (!actors || actors.length === 0) continue;

    const primary = actors[0];
    const primaryColor = normalizeHex(primary.color, '#2563EB');
    const isAnyEditing = actors.some((a) => a.isEditing);

    canvasCtx.save();
    canvasCtx.strokeStyle = primaryColor;
    canvasCtx.lineWidth = (isAnyEditing ? 2.6 : 2) / safeZoom;
    if (!isAnyEditing) {
      canvasCtx.setLineDash([6 / safeZoom, 3 / safeZoom]);
    }

    if (obj.type === 'connector') {
      const x1 = obj.x;
      const y1 = obj.y;
      const x2 = obj.x + obj.w;
      const y2 = obj.y + obj.h;
      canvasCtx.lineWidth = (isAnyEditing ? 4 : 3) / safeZoom;
      canvasCtx.beginPath();
      canvasCtx.moveTo(x1, y1);
      canvasCtx.lineTo(x2, y2);
      canvasCtx.stroke();
      canvasCtx.setLineDash([]);
      canvasCtx.fillStyle = primaryColor;
      for (const [hx, hy] of [[x1, y1], [x2, y2]]) {
        canvasCtx.beginPath();
        canvasCtx.arc(hx, hy, 4.5 / safeZoom, 0, Math.PI * 2);
        canvasCtx.fill();
      }
    } else {
      const rot = typeof normalizeRotation === 'function' ? normalizeRotation(obj.rotation) : 0;
      const cx = obj.x + obj.w / 2;
      const cy = obj.y + obj.h / 2;
      if (rot !== 0) {
        canvasCtx.translate(cx, cy);
        canvasCtx.rotate((rot * Math.PI) / 180);
        canvasCtx.translate(-cx, -cy);
      }
      if (obj.type === 'ellipse') {
        canvasCtx.beginPath();
        canvasCtx.ellipse(cx, cy, Math.max(1, obj.w / 2 + pad), Math.max(1, obj.h / 2 + pad), 0, 0, Math.PI * 2);
        canvasCtx.stroke();
      } else {
        traceRoundedPill(canvasCtx, obj.x - pad, obj.y - pad, obj.w + pad * 2, obj.h + pad * 2, 10 / safeZoom);
        canvasCtx.stroke();
      }
    }
    canvasCtx.restore();

    // Draw crisp collaborator name badge(s) in horizontal world space above object bounds
    const bounds = typeof getBounds === 'function'
      ? getBounds(obj)
      : { minX: obj.x, minY: obj.y, maxX: obj.x + obj.w, maxY: obj.y + obj.h };
    const shown = actors.slice(0, 2);
    const overflow = actors.length - shown.length;

    canvasCtx.save();
    canvasCtx.font = `600 ${11 / safeZoom}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    canvasCtx.textAlign = 'left';
    canvasCtx.textBaseline = 'middle';

    const pillH = 20 / safeZoom;
    const padX = 8 / safeZoom;
    const gap = 4 / safeZoom;
    const dotSpace = 9 / safeZoom;

    const specs = shown.map((actor) => {
      const first = actor.name.split(/\s+/)[0].slice(0, 14) || 'Editor';
      const text = actor.isEditing ? `${first} · editing` : first;
      const w = canvasCtx.measureText(text).width + padX * 2 + (actor.isEditing ? dotSpace : 0);
      return {
        text,
        w,
        color: normalizeHex(actor.color, '#2563EB'),
        isEditing: actor.isEditing,
      };
    });
    if (overflow > 0) {
      const text = `+${overflow}`;
      specs.push({
        text,
        w: canvasCtx.measureText(text).width + padX * 2,
        color: '#334155',
        isEditing: false,
      });
    }

    const totalW = specs.reduce((acc, s) => acc + s.w, 0) + gap * Math.max(0, specs.length - 1);
    let cursorX = obj.type === 'frame'
      ? Math.max(bounds.minX, bounds.maxX - totalW)
      : bounds.minX;
    const pillY = bounds.minY - pillH - 6 / safeZoom;

    for (const s of specs) {
      traceRoundedPill(canvasCtx, cursorX, pillY, s.w, pillH, 10 / safeZoom);
      canvasCtx.fillStyle = s.color;
      canvasCtx.fill();
      canvasCtx.lineWidth = 1.2 / safeZoom;
      canvasCtx.strokeStyle = '#FFFFFF';
      canvasCtx.stroke();

      let textX = cursorX + padX;
      if (s.isEditing) {
        canvasCtx.fillStyle = '#FFFFFF';
        canvasCtx.beginPath();
        canvasCtx.arc(textX + 2.5 / safeZoom, pillY + pillH / 2, 2.5 / safeZoom, 0, Math.PI * 2);
        canvasCtx.fill();
        textX += dotSpace;
      }

      canvasCtx.fillStyle = '#FFFFFF';
      canvasCtx.fillText(s.text, textX, pillY + pillH / 2 + 0.5 / safeZoom);
      cursorX += s.w + gap;
    }

    canvasCtx.restore();
  }
}

function drawRemoteCursors(canvasCtx) {
  const cursors = boardPresence.getVisibleCursors();
  if (cursors.length === 0) return;

  const invScale = 1 / Math.max(0.2, zoom);
  for (const peer of cursors) {
    const cx = peer.cursor.x;
    const cy = peer.cursor.y;
    const color = normalizeHex(peer.color, '#2563EB');
    const label = peer.name.split(/\s+/)[0].slice(0, 16) || 'Guest';

    canvasCtx.save();
    canvasCtx.translate(cx, cy);
    canvasCtx.scale(invScale, invScale);

    // Crisp pointer arrow with white outline for contrast on any board background
    canvasCtx.beginPath();
    canvasCtx.moveTo(0, 0);
    canvasCtx.lineTo(0, 17);
    canvasCtx.lineTo(4.5, 13.5);
    canvasCtx.lineTo(7.5, 20);
    canvasCtx.lineTo(10, 18.8);
    canvasCtx.lineTo(7.1, 12.6);
    canvasCtx.lineTo(12.5, 12.6);
    canvasCtx.closePath();
    canvasCtx.fillStyle = color;
    canvasCtx.fill();
    canvasCtx.lineWidth = 1.4;
    canvasCtx.strokeStyle = '#FFFFFF';
    canvasCtx.stroke();

    // Name pill positioned slightly down-right of pointer tip
    canvasCtx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const textW = canvasCtx.measureText(label).width;
    const padX = 7;
    const pillX = 12;
    const pillY = 16;
    const pillW = textW + padX * 2;
    const pillH = 20;

    canvasCtx.fillStyle = color;
    drawRoundedRect(pillX, pillY, pillW, pillH, 10);
    canvasCtx.fill();
    canvasCtx.strokeStyle = '#FFFFFF';
    canvasCtx.lineWidth = 1.2;
    canvasCtx.stroke();

    canvasCtx.fillStyle = '#FFFFFF';
    canvasCtx.textAlign = 'left';
    canvasCtx.textBaseline = 'middle';
    canvasCtx.fillText(label, pillX + padX, pillY + pillH / 2 + 0.5);

    canvasCtx.restore();
  }
}
