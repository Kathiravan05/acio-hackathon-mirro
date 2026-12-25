/**
 * Pure whiteboard geometry, layering, hidden-object detection, and mirroring algorithms.
 * Shared as the canonical specification by backend utilities and unit tests.
 */
import { normalizeOptionalColor, normalizeRotation, normalizeZIndex } from './validation.js';

/**
 * Computes the normalized axis-aligned bounding box for any object,
 * correctly handling negative connector deltas and arbitrary rotations.
 *
 * @param {Object} obj - Board object with x, y, w, h, type, and optional rotation.
 * @returns {{ minX: number, minY: number, maxX: number, maxY: number }}
 */
export function getObjectBounds(obj) {
  const x = Number(obj?.x || 0);
  const y = Number(obj?.y || 0);
  const w = Number(obj?.w || 0);
  const h = Number(obj?.h || 0);
  const rot = obj?.type === 'connector' ? 0 : normalizeRotation(obj?.rotation);

  if (rot === 0) {
    return {
      minX: Math.min(x, x + w),
      minY: Math.min(y, y + h),
      maxX: Math.max(x, x + w),
      maxY: Math.max(y, y + h),
    };
  }

  const cx = x + w / 2;
  const cy = y + h / 2;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = w / 2;
  const hh = h / 2;
  const corners = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lx, ly] of corners) {
    const wx = cx + lx * cos - ly * sin;
    const wy = cy + lx * sin + ly * cos;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  }
  return {
    minX: Math.floor(minX),
    minY: Math.floor(minY),
    maxX: Math.ceil(maxX),
    maxY: Math.ceil(maxY),
  };
}

/**
 * Classifies objects into fixed vertical rendering tiers so frames stay behind shapes
 * and connectors stay cleanly on top.
 *
 * @param {Object} obj - Board object.
 * @returns {'frame'|'shape'|'connector'}
 */
export function getLayerTier(obj) {
  if (obj?.type === 'frame') return 'frame';
  if (obj?.type === 'connector') return 'connector';
  return 'shape';
}

/**
 * Computes updated zIndex assignments for front/forward/backward/back inside each tier.
 * Returns only objects whose zIndex actually changed (empty array when already at boundary).
 *
 * @param {Array<Object>} objects - Current board objects.
 * @param {Set<string>|Array<string>} selectedIds - Selected object IDs.
 * @param {'front'|'forward'|'backward'|'back'} action - Desired layer operation.
 * @returns {Array<{ id: string, zIndex: number }>} Minimal batch update list.
 */
export function computeLayerOrder(objects, selectedIds, action) {
  const sel = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  if (sel.size === 0 || !['front', 'forward', 'backward', 'back'].includes(action)) {
    return [];
  }

  const tiers = { frame: [], shape: [], connector: [] };
  for (const obj of objects || []) {
    tiers[getLayerTier(obj)].push(obj);
  }

  const updates = [];
  for (const tierName of ['frame', 'shape', 'connector']) {
    const list = tiers[tierName].slice().sort((a, b) => normalizeZIndex(a.zIndex) - normalizeZIndex(b.zIndex));
    if (!list.some((o) => sel.has(o.id)) || list.length <= 1) continue;

    const next = list.slice();
    if (action === 'front') {
      const rest = next.filter((o) => !sel.has(o.id));
      const picked = next.filter((o) => sel.has(o.id));
      next.length = 0;
      next.push(...rest, ...picked);
    } else if (action === 'back') {
      const picked = next.filter((o) => sel.has(o.id));
      const rest = next.filter((o) => !sel.has(o.id));
      next.length = 0;
      next.push(...picked, ...rest);
    } else if (action === 'forward') {
      for (let i = next.length - 2; i >= 0; i -= 1) {
        if (sel.has(next[i].id) && !sel.has(next[i + 1].id)) {
          [next[i], next[i + 1]] = [next[i + 1], next[i]];
        }
      }
    } else if (action === 'backward') {
      for (let i = 1; i < next.length; i += 1) {
        if (sel.has(next[i].id) && !sel.has(next[i - 1].id)) {
          [next[i], next[i - 1]] = [next[i - 1], next[i]];
        }
      }
    }

    const orderChanged = next.some((o, i) => o.id !== list[i].id);
    if (!orderChanged) continue;

    next.forEach((o, idx) => {
      if (normalizeZIndex(o.zIndex) !== idx) {
        updates.push({ id: o.id, zIndex: idx });
      }
    });
  }

  return updates;
}

/**
 * Returns objects sorted front-to-back (matching canvas visual stacking order:
 * connectors -> shapes -> frames, highest zIndex first within each tier).
 *
 * @param {Array<Object>} objects - Board objects.
 * @returns {Array<Object>} Front-to-back ordered list.
 */
export function getObjectsInFrontToBackOrder(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const byZ = (a, b) => normalizeZIndex(a.zIndex) - normalizeZIndex(b.zIndex);
  return [
    ...list.filter((o) => o.type === 'connector').sort(byZ).reverse(),
    ...list.filter((o) => o.type !== 'frame' && o.type !== 'connector').sort(byZ).reverse(),
    ...list.filter((o) => o.type === 'frame').sort(byZ).reverse(),
  ];
}

/**
 * Groups buried objects under the front-most opaque object that fully covers them.
 * Used by the canvas "N behind" pill badge and X-ray ghost preview.
 *
 * @param {Array<Object>} objects - Board objects.
 * @returns {Array<{ covererId: string, hiddenIds: string[] }>}
 */
export function findHiddenObjectGroups(objects) {
  const frontToBack = getObjectsInFrontToBackOrder(objects);
  const opaqueCoverers = [];
  const groupMap = new Map();

  for (const obj of frontToBack) {
    const b = getObjectBounds(obj);
    const coverer = opaqueCoverers.find(
      (c) => b.minX >= c.bounds.minX && b.maxX <= c.bounds.maxX && b.minY >= c.bounds.minY && b.maxY <= c.bounds.maxY,
    );
    if (coverer) {
      if (!groupMap.has(coverer.id)) groupMap.set(coverer.id, []);
      groupMap.get(coverer.id).push(obj.id);
    }
    const isOpaque = obj.type === 'sticky'
      || obj.type === 'rect'
      || obj.type === 'ellipse'
      || obj.type === 'halfcircle'
      || (obj.type === 'text' && Boolean(normalizeOptionalColor(obj.bgColor)));
    if (isOpaque) {
      opaqueCoverers.push({ id: obj.id, bounds: b });
    }
  }
  return Array.from(groupMap.entries()).map(([covererId, hiddenIds]) => ({ covererId, hiddenIds }));
}

/**
 * Returns the flat Set of IDs for all objects completely buried behind an opaque object.
 *
 * @param {Array<Object>} objects - Board objects.
 * @returns {Set<string>}
 */
export function findHiddenObjectIds(objects) {
  const hidden = new Set();
  for (const group of findHiddenObjectGroups(objects)) {
    for (const id of group.hiddenIds) hidden.add(id);
  }
  return hidden;
}

/**
 * Checks whether a world-space point lies inside a frame's unrotated local box.
 */
function isPointInFrame(px, py, frame) {
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  const rot = normalizeRotation(frame.rotation);
  let lx = px;
  let ly = py;
  if (rot !== 0) {
    const rad = (-rot * Math.PI) / 180;
    const dx = px - cx;
    const dy = py - cy;
    lx = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
    ly = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
  }
  return lx >= frame.x && lx <= frame.x + frame.w && ly >= frame.y && ly <= frame.y + frame.h;
}

/**
 * Computes lossless mirror patches for selected objects and any children inside selected frames.
 * Double-mirroring on the same axis restores exact original coordinates, flip flags, and rotations.
 *
 * @param {Array<Object>} objects - All objects on the board.
 * @param {Set<string>|Array<string>} selectedIds - Selected object IDs.
 * @param {'x'|'y'} axis - Mirror axis ('x' = horizontal, 'y' = vertical).
 * @returns {Array<Object>} Minimal batch patches keyed by object id.
 */
export function computeMirrorUpdates(objects, selectedIds, axis) {
  const sel = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  if (sel.size === 0 || (axis !== 'x' && axis !== 'y')) return [];

  const list = Array.isArray(objects) ? objects : [];
  const selected = list.filter((o) => sel.has(o.id));
  if (selected.length === 0) return [];

  const selectedFrames = selected.filter((o) => o.type === 'frame');
  const patchById = new Map();

  function recordSelfMirror(obj) {
    if (obj.type === 'connector') {
      patchById.set(
        obj.id,
        axis === 'x'
          ? { id: obj.id, x: Math.round(obj.x + obj.w), w: Math.round(-obj.w) }
          : { id: obj.id, y: Math.round(obj.y + obj.h), h: Math.round(-obj.h) },
      );
      return;
    }
    const rot = normalizeRotation(obj.rotation);
    const patch = axis === 'x'
      ? { id: obj.id, flipX: !obj.flipX }
      : { id: obj.id, flipY: !obj.flipY };
    if (rot !== 0) patch.rotation = normalizeRotation(-rot);
    patchById.set(obj.id, patch);
  }

  function recordChildMirror(child, frame) {
    const fx = frame.x + frame.w / 2;
    const fy = frame.y + frame.h / 2;
    if (child.type === 'connector') {
      patchById.set(
        child.id,
        axis === 'x'
          ? { id: child.id, x: Math.round(2 * fx - child.x), w: Math.round(-child.w) }
          : { id: child.id, y: Math.round(2 * fy - child.y), h: Math.round(-child.h) },
      );
      return;
    }
    const rot = normalizeRotation(child.rotation);
    const patch = axis === 'x'
      ? {
          id: child.id,
          x: Math.round(2 * fx - child.x - child.w),
          flipX: !child.flipX,
        }
      : {
          id: child.id,
          y: Math.round(2 * fy - child.y - child.h),
          flipY: !child.flipY,
        };
    if (rot !== 0) patch.rotation = normalizeRotation(-rot);
    patchById.set(child.id, patch);
  }

  const handledByFrame = new Set();
  const topFrames = selectedFrames.filter(
    (f) => !selectedFrames.some((other) => other.id !== f.id && isPointInFrame(f.x + f.w / 2, f.y + f.h / 2, other)),
  );
  for (const frame of topFrames) {
    recordSelfMirror(frame);
    handledByFrame.add(frame.id);
    for (const obj of list) {
      if (obj.id === frame.id || handledByFrame.has(obj.id)) continue;
      const ocx = obj.x + obj.w / 2;
      const ocy = obj.y + obj.h / 2;
      if (isPointInFrame(ocx, ocy, frame)) {
        recordChildMirror(obj, frame);
        handledByFrame.add(obj.id);
      }
    }
  }

  for (const obj of selected) {
    if (handledByFrame.has(obj.id)) continue;
    recordSelfMirror(obj);
  }

  return [...patchById.values()];
}
