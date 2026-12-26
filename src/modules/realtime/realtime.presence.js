/**
 * Ephemeral in-memory collaborator presence tracker for active whiteboard rooms.
 * Stores connected socket metadata, active tool, and clamped world-space cursor coordinates.
 * Intentionally excludes emails, session tokens, and persistent storage.
 * @module modules/realtime/realtime.presence
 */

const MIN_CURSOR_COORD = -100000;
const MAX_CURSOR_COORD = 100000;
const MAX_SELECTED_IDS = 50;
const MAX_TRANSFORM_PATCHES = 50;
const OBJECT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const ALLOWED_TOOLS = new Set([
  'select',
  'hand',
  'sticky',
  'rect',
  'ellipse',
  'halfcircle',
  'text',
  'connector',
  'frame',
]);

/**
 * Validates and clamps a world-space cursor coordinate pair.
 * Returns null if cursor is cleared or malformed.
 *
 * @param {unknown} rawCursor
 * @returns {{ x: number, y: number } | null}
 */
export function sanitizeCursor(rawCursor) {
  if (!rawCursor || typeof rawCursor !== 'object') return null;
  const x = Number(rawCursor.x);
  const y = Number(rawCursor.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    x: Math.max(MIN_CURSOR_COORD, Math.min(MAX_CURSOR_COORD, Math.round(x))),
    y: Math.max(MIN_CURSOR_COORD, Math.min(MAX_CURSOR_COORD, Math.round(y))),
  };
}

/**
 * Normalizes an optional tool identifier against Mirro's supported toolbar tools.
 *
 * @param {unknown} rawTool
 * @param {string} [fallback='select']
 * @returns {string}
 */
export function sanitizeTool(rawTool, fallback = 'select') {
  const key = String(rawTool || '').trim().toLowerCase();
  return ALLOWED_TOOLS.has(key) ? key : fallback;
}

/**
 * Validates a single board object identifier.
 *
 * @param {unknown} rawId
 * @returns {string | null}
 */
export function sanitizeObjectId(rawId) {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  return OBJECT_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Validates and deduplicates an array of selected object identifiers.
 *
 * @param {unknown} rawIds
 * @returns {string[]}
 */
export function sanitizeSelectedIds(rawIds) {
  if (!Array.isArray(rawIds)) return [];
  const seen = new Set();
  for (const item of rawIds) {
    const clean = sanitizeObjectId(item);
    if (clean) {
      seen.add(clean);
      if (seen.size >= MAX_SELECTED_IDS) break;
    }
  }
  return [...seen];
}

/**
 * Validates and clamps an array of live ephemeral object geometry patches during drag/resize/rotate.
 *
 * @param {unknown} rawPatches
 * @returns {Array<{ id: string, x: number, y: number, w: number, h: number, rotation: number }>}
 */
export function sanitizeTransformPatches(rawPatches) {
  if (!Array.isArray(rawPatches)) return [];
  const seen = new Set();
  const clean = [];
  for (const raw of rawPatches) {
    if (!raw || typeof raw !== 'object') continue;
    const id = sanitizeObjectId(raw.id);
    if (!id || seen.has(id)) continue;
    const x = Number(raw.x);
    const y = Number(raw.y);
    const w = Number(raw.w);
    const h = Number(raw.h);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
      continue;
    }
    const rotNum = Number(raw.rotation);
    const rotation = Number.isFinite(rotNum) ? (((Math.round(rotNum) % 360) + 360) % 360) : 0;
    seen.add(id);
    clean.push({
      id,
      x: Math.max(MIN_CURSOR_COORD, Math.min(MAX_CURSOR_COORD, Math.round(x))),
      y: Math.max(MIN_CURSOR_COORD, Math.min(MAX_CURSOR_COORD, Math.round(y))),
      w: Math.max(MIN_CURSOR_COORD, Math.min(MAX_CURSOR_COORD, Math.round(w))),
      h: Math.max(MIN_CURSOR_COORD, Math.min(MAX_CURSOR_COORD, Math.round(h))),
      rotation,
    });
    if (clean.length >= MAX_TRANSFORM_PATCHES) break;
  }
  return clean;
}

/**
 * Formats an internal presence record into a safe wire payload.
 *
 * @param {object} entry
 * @returns {{ connectionId: string, userId: string, name: string, color: string, role: string, cursor: { x: number, y: number } | null, tool: string, selectedIds: string[], editingId: string | null, transforms: Array<{ id: string, x: number, y: number, w: number, h: number, rotation: number }>, lastActive: number }}
 */
function toPublicEntry(entry) {
  return {
    connectionId: entry.connectionId,
    userId: entry.userId,
    name: entry.name,
    color: entry.color,
    role: entry.role,
    cursor: entry.cursor ? { x: entry.cursor.x, y: entry.cursor.y } : null,
    tool: entry.tool,
    selectedIds: [...(entry.selectedIds || [])],
    editingId: entry.editingId || null,
    transforms: (entry.transforms || []).map((t) => ({ ...t })),
    lastActive: entry.lastActive,
  };
}

/**
 * Creates a room-scoped ephemeral presence registry.
 */
export function createPresenceTracker() {
  /** @type {Map<string, Map<string, object>>} */
  const boards = new Map();

  function join(boardId, meta) {
    if (!boardId || !meta?.connectionId) return null;
    let roomMap = boards.get(boardId);
    if (!roomMap) {
      roomMap = new Map();
      boards.set(boardId, roomMap);
    }
    const entry = {
      connectionId: String(meta.connectionId),
      userId: String(meta.userId || ''),
      name: String(meta.userName || meta.name || 'Collaborator').slice(0, 80),
      color: String(meta.userColor || meta.color || '#2563EB').slice(0, 20),
      role: String(meta.role || 'viewer'),
      cursor: null,
      tool: 'select',
      selectedIds: [],
      editingId: null,
      transforms: [],
      lastActive: Date.now(),
    };
    roomMap.set(entry.connectionId, entry);
    return toPublicEntry(entry);
  }

  function leave(boardId, connectionId) {
    const roomMap = boards.get(boardId);
    if (!roomMap) return null;
    const entry = roomMap.get(connectionId);
    if (!entry) return null;
    roomMap.delete(connectionId);
    if (roomMap.size === 0) {
      boards.delete(boardId);
    }
    return toPublicEntry(entry);
  }

  function updateCursor(boardId, connectionId, rawCursor, rawTool) {
    const roomMap = boards.get(boardId);
    if (!roomMap) return null;
    const entry = roomMap.get(connectionId);
    if (!entry) return null;
    entry.cursor = sanitizeCursor(rawCursor);
    if (rawTool !== undefined) {
      entry.tool = sanitizeTool(rawTool, entry.tool);
    }
    entry.lastActive = Date.now();
    return toPublicEntry(entry);
  }

  function updateSelection(boardId, connectionId, rawSelectedIds, rawEditingId) {
    const roomMap = boards.get(boardId);
    if (!roomMap) return null;
    const entry = roomMap.get(connectionId);
    if (!entry) return null;
    const editingId = sanitizeObjectId(rawEditingId);
    const nextIds = new Set(sanitizeSelectedIds(rawSelectedIds));
    if (editingId && !nextIds.has(editingId) && nextIds.size < MAX_SELECTED_IDS) {
      nextIds.add(editingId);
    }
    entry.selectedIds = [...nextIds];
    entry.editingId = editingId;
    entry.lastActive = Date.now();
    return toPublicEntry(entry);
  }

  function updateTransform(boardId, connectionId, rawPatches) {
    const roomMap = boards.get(boardId);
    if (!roomMap) return null;
    const entry = roomMap.get(connectionId);
    if (!entry) return null;
    entry.transforms = sanitizeTransformPatches(rawPatches);
    entry.lastActive = Date.now();
    return toPublicEntry(entry);
  }

  function updateRole(boardId, userId, nextRole) {
    const roomMap = boards.get(boardId);
    if (!roomMap || !userId || !nextRole) return [];
    const updated = [];
    for (const entry of roomMap.values()) {
      if (entry.userId === userId) {
        entry.role = String(nextRole);
        if (entry.role === 'viewer') {
          entry.selectedIds = [];
          entry.editingId = null;
          entry.transforms = [];
        }
        updated.push(toPublicEntry(entry));
      }
    }
    return updated;
  }

  function listBoardPresence(boardId) {
    const roomMap = boards.get(boardId);
    if (!roomMap) return [];
    return [...roomMap.values()].map(toPublicEntry);
  }

  function getStats() {
    const perBoard = {};
    let total = 0;
    for (const [bId, map] of boards.entries()) {
      perBoard[bId] = map.size;
      total += map.size;
    }
    return { boardCount: boards.size, totalPresence: total, boards: perBoard };
  }

  function clear() {
    boards.clear();
  }

  return {
    join,
    leave,
    updateCursor,
    updateSelection,
    updateTransform,
    updateRole,
    listBoardPresence,
    getStats,
    clear,
  };
}
