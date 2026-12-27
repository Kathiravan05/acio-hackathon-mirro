/**
 * Pure deterministic layout engines for M6 AI Facilitator canvas outputs.
 * Computes non-overlapping frames, sticky grids, layered architecture diagrams,
 * signed Mirro connector arrows, and summary cards with zero DB dependencies.
 * @module modules/ai/ai.layout
 */
import { makeId } from '../../utils/crypto.js';
import { DEFAULT_OBJECT_STYLE } from '../../constants/board.constants.js';
import { clampCoord, clampObjectSize, normalizeZIndex } from '../../utils/validation.js';

/**
 * Computes the bounding box enclosing an array of board objects.
 * Returns a sensible origin when the board is empty.
 *
 * @param {Array<object>} objs
 * @returns {{ minX: number, minY: number, maxX: number, maxY: number }}
 */
export function computeObjectsBounds(objs) {
  if (!Array.isArray(objs) || objs.length === 0) {
    return { minX: 80, minY: 80, maxX: 80, maxY: 80 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const o of objs) {
    const x1 = Number(o.x || 0);
    const y1 = Number(o.y || 0);
    const x2 = x1 + Number(o.w || 0);
    const y2 = y1 + Number(o.h || 0);
    minX = Math.min(minX, x1, x2);
    minY = Math.min(minY, y1, y2);
    maxX = Math.max(maxX, x1, x2);
    maxY = Math.max(maxY, y1, y2);
  }
  if (!Number.isFinite(minX)) return { minX: 80, minY: 80, maxX: 80, maxY: 80 };
  return { minX, minY, maxX, maxY };
}

/**
 * Builds an atomic CRDT object creation payload with full Mirro defaults.
 *
 * @param {string} boardId
 * @param {object} overrides
 * @param {number} zIndex
 * @returns {object}
 */
function buildAiObject(boardId, overrides, zIndex) {
  const type = overrides.type || 'sticky';
  const def = DEFAULT_OBJECT_STYLE[type] || DEFAULT_OBJECT_STYLE.sticky;
  const { w, h } = clampObjectSize(type, overrides.w ?? def.w, overrides.h ?? def.h);
  return {
    id: overrides.id || makeId('obj_ai'),
    boardId,
    type,
    x: clampCoord(overrides.x, 80),
    y: clampCoord(overrides.y, 80),
    w,
    h,
    text: String(overrides.text ?? def.text).slice(0, 5000),
    color: overrides.color || def.color,
    rotation: 0,
    textColor: overrides.textColor || def.textColor,
    fontFamily: overrides.fontFamily || def.fontFamily,
    fontSize: Number(overrides.fontSize || def.fontSize),
    isBold: overrides.isBold !== undefined ? Boolean(overrides.isBold) : Boolean(def.isBold),
    isItalic: overrides.isItalic !== undefined ? Boolean(overrides.isItalic) : Boolean(def.isItalic),
    bgColor: overrides.bgColor || '',
    flipX: false,
    flipY: false,
    textAlign: overrides.textAlign || '',
    textVAlign: overrides.textVAlign || '',
    zIndex: normalizeZIndex(zIndex),
  };
}

/**
 * Returns the highest current zIndex on the board so generated shapes layer cleanly.
 *
 * @param {Array<object>} objs
 * @returns {number}
 */
export function getMaxZIndex(objs) {
  let maxZ = 0;
  for (const o of objs || []) {
    const z = Number(o?.zIndex || 0);
    if (Number.isFinite(z) && z > maxZ) maxZ = z;
  }
  return maxZ;
}

/**
 * Computes theme frame creations and sticky note moves for AI clustering.
 * Also captures exact `beforeUpdates` so Undo restores every sticky note cleanly.
 *
 * @param {object} params
 * @param {string} params.boardId
 * @param {Array<{title: string, description: string, color: string, stickyIds: string[]}>} params.themes
 * @param {Array<object>} params.selectedStickies
 * @param {Array<object>} params.allObjects
 * @returns {{ creates: object[], updates: object[], undoCreates: string[], undoUpdates: object[] }}
 */
function objectBox(obj) {
  const x1 = Number(obj?.x || 0);
  const y1 = Number(obj?.y || 0);
  const x2 = x1 + Number(obj?.w || 0);
  const y2 = y1 + Number(obj?.h || 0);
  return {
    minX: Math.min(x1, x2),
    minY: Math.min(y1, y2),
    maxX: Math.max(x1, x2),
    maxY: Math.max(y1, y2),
  };
}

function boxesOverlap(a, b, pad = 20) {
  return (
    a.minX - pad < b.maxX
    && a.maxX + pad > b.minX
    && a.minY - pad < b.maxY
    && a.maxY + pad > b.minY
  );
}

export function buildClusterMutation({ boardId, themes, selectedStickies, allObjects }) {
  const stickyById = new Map(selectedStickies.map((s) => [s.id, s]));
  const bounds = computeObjectsBounds(selectedStickies);
  const frameGap = 48;
  const padX = 28;
  const padTop = 58;
  const padBottom = 28;
  const noteGap = 18;
  const maxRowWidth = 1700;

  let curZ = getMaxZIndex(allObjects);
  const frameBaseZ = curZ + 1;
  const noteBaseZ = frameBaseZ + themes.length + 1;

  // First plan frames and sticky positions relative to (0, 0) so we know the exact footprint.
  const planned = [];
  let cursorX = 0;
  let cursorY = 0;
  let rowMaxH = 0;
  let totalW = 0;
  let totalH = 0;

  themes.forEach((theme) => {
    const members = theme.stickyIds.map((id) => stickyById.get(id)).filter(Boolean);
    if (members.length === 0) return;

    const cols = members.length <= 2 ? members.length : members.length <= 6 ? 2 : 3;
    const rows = Math.ceil(members.length / cols);
    const cellW = 220;
    const cellH = 180;
    const frameW = padX * 2 + cols * cellW + (cols - 1) * noteGap;
    const frameH = padTop + padBottom + rows * cellH + (rows - 1) * noteGap;

    if (cursorX > 0 && cursorX + frameW > maxRowWidth) {
      cursorX = 0;
      cursorY += rowMaxH + frameGap;
      rowMaxH = 0;
    }

    planned.push({ theme, members, cols, cellW, cellH, relX: cursorX, relY: cursorY, frameW, frameH });
    totalW = Math.max(totalW, cursorX + frameW);
    totalH = Math.max(totalH, cursorY + frameH);
    cursorX += frameW + frameGap;
    rowMaxH = Math.max(rowMaxH, frameH);
  });

  let startX = clampCoord(bounds.minX, 80);
  let startY = clampCoord(bounds.minY, 80);

  // If clustering a subset of objects would cover any unselected object, move the
  // cluster frames cleanly to open space to the right of all unselected items.
  const unselected = (allObjects || []).filter((o) => o && !stickyById.has(o.id));
  if (unselected.length > 0 && totalW > 0 && totalH > 0) {
    const plannedBox = {
      minX: startX,
      minY: startY,
      maxX: startX + totalW,
      maxY: startY + totalH,
    };
    const wouldOverlap = unselected.some((o) => boxesOverlap(plannedBox, objectBox(o), 24));
    if (wouldOverlap) {
      const unselectedBounds = computeObjectsBounds(unselected);
      startX = clampCoord(unselectedBounds.maxX + 80, 80);
      startY = clampCoord(unselectedBounds.minY, 80);
    }
  }

  const creates = [];
  const updates = [];
  const undoUpdates = [];
  let noteOrder = 0;

  planned.forEach((plan, tIdx) => {
    const { theme, members, cols, cellW, cellH, relX, relY, frameW, frameH } = plan;
    const frameX = clampCoord(startX + relX, 80);
    const frameY = clampCoord(startY + relY, 80);

    const frameObj = buildAiObject(
      boardId,
      {
        type: 'frame',
        x: frameX,
        y: frameY,
        w: frameW,
        h: frameH,
        text: theme.title,
        color: theme.color || '#E2E8F0',
        textColor: '#334155',
        isBold: true,
      },
      frameBaseZ + tIdx,
    );
    creates.push(frameObj);

    members.forEach((sticky, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const nextX = clampCoord(frameX + padX + col * (cellW + noteGap), 80);
      const nextY = clampCoord(frameY + padTop + row * (cellH + noteGap), 80);
      const nextZ = normalizeZIndex(noteBaseZ + noteOrder++);

      undoUpdates.push({
        id: sticky.id,
        x: Number(sticky.x),
        y: Number(sticky.y),
        w: Number(sticky.w),
        h: Number(sticky.h),
        color: sticky.color,
        zIndex: Number(sticky.zIndex || 0),
      });

      updates.push({
        id: sticky.id,
        x: nextX,
        y: nextY,
        w: cellW,
        h: cellH,
        color: theme.color || sticky.color,
        zIndex: nextZ,
      });
    });
  });

  return {
    creates,
    updates,
    undoCreates: creates.map((c) => c.id),
    undoUpdates,
  };
}

/**
 * Computes connector endpoints connecting the nearest outer faces of two axis-aligned nodes.
 * Preserves Mirro's signed (x, y, w, h) connector format so arrows point from source to target.
 *
 * @param {object} fromNode
 * @param {object} toNode
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
function computeConnectorVector(fromNode, toNode) {
  const fcx = fromNode.x + fromNode.w / 2;
  const fcy = fromNode.y + fromNode.h / 2;
  const tcx = toNode.x + toNode.w / 2;
  const tcy = toNode.y + toNode.h / 2;
  const dx = tcx - fcx;
  const dy = tcy - fcy;

  let startX = fcx;
  let startY = fcy;
  let endX = tcx;
  let endY = tcy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) {
      startX = fromNode.x + fromNode.w;
      endX = toNode.x;
    } else {
      startX = fromNode.x;
      endX = toNode.x + toNode.w;
    }
  } else if (dy >= 0) {
    startY = fromNode.y + fromNode.h;
    endY = toNode.y;
  } else {
    startY = fromNode.y;
    endY = toNode.y + toNode.h;
  }

  return {
    x: Math.round(startX),
    y: Math.round(startY),
    w: Math.round(endX - startX),
    h: Math.round(endY - startY),
  };
}

/**
 * Computes a clean left-to-right tiered architecture diagram as editable Mirro shapes + connectors.
 * Places the diagram beside existing board content when no explicit origin is provided.
 *
 * @param {object} params
 * @param {string} params.boardId
 * @param {string} params.title
 * @param {Array<{key: string, label: string, type: string, tier: number, color: string}>} params.nodes
 * @param {Array<{from: string, to: string, label: string}>} params.edges
 * @param {Array<object>} params.allObjects
 * @param {number|null} [params.originX]
 * @param {number|null} [params.originY]
 * @returns {{ creates: object[], updates: object[], undoCreates: string[], undoUpdates: object[] }}
 */
export function buildDiagramMutation({
  boardId,
  title,
  nodes,
  edges,
  allObjects,
  originX = null,
  originY = null,
}) {
  const existingBounds = computeObjectsBounds(allObjects);
  const hasExisting = Array.isArray(allObjects) && allObjects.length > 0;
  const startX = originX !== null ? originX : (hasExisting ? existingBounds.maxX + 120 : 120);
  const startY = originY !== null ? originY : (hasExisting ? existingBounds.minY : 100);

  // Group nodes into ordered columns by tier (0..6)
  const tierMap = new Map();
  for (const node of nodes) {
    const t = Number.isFinite(node.tier) ? node.tier : 0;
    if (!tierMap.has(t)) tierMap.set(t, []);
    tierMap.get(t).push(node);
  }
  const sortedTiers = [...tierMap.keys()].sort((a, b) => a - b);

  const colGap = 110;
  const rowGap = 48;
  const padX = 48;
  const padTop = 74;
  const padBottom = 48;
  const nodeW = 210;
  const nodeH = 110;

  let maxRows = 1;
  for (const tierNodes of tierMap.values()) {
    maxRows = Math.max(maxRows, tierNodes.length);
  }

  const innerW = sortedTiers.length * nodeW + Math.max(0, sortedTiers.length - 1) * colGap;
  const innerH = maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap;
  const frameW = padX * 2 + innerW;
  const frameH = padTop + padBottom + innerH;

  let curZ = getMaxZIndex(allObjects);
  const creates = [];

  const frameObj = buildAiObject(
    boardId,
    {
      type: 'frame',
      x: startX,
      y: startY,
      w: frameW,
      h: frameH,
      text: title || 'AI Architecture Diagram',
      color: '#E2E8F0',
      textColor: '#334155',
      isBold: true,
    },
    ++curZ,
  );
  creates.push(frameObj);

  const placedByKey = new Map();
  sortedTiers.forEach((tier, colIdx) => {
    const tierNodes = tierMap.get(tier) || [];
    const colHeight = tierNodes.length * nodeH + Math.max(0, tierNodes.length - 1) * rowGap;
    const colStartY = startY + padTop + Math.round((innerH - colHeight) / 2);
    const colX = startX + padX + colIdx * (nodeW + colGap);

    tierNodes.forEach((node, rowIdx) => {
      const y = colStartY + rowIdx * (nodeH + rowGap);
      const shape = buildAiObject(
        boardId,
        {
          type: node.type || 'rect',
          x: colX,
          y,
          w: node.type === 'ellipse' ? 190 : nodeW,
          h: node.type === 'sticky' ? 130 : nodeH,
          text: node.label,
          color: node.color || '#BFDBFE',
          textColor: '#0F172A',
          isBold: node.type !== 'sticky',
          textAlign: 'center',
          textVAlign: 'middle',
        },
        ++curZ,
      );
      placedByKey.set(node.key, shape);
      creates.push(shape);
    });
  });

  // Layer connectors cleanly above the frame and between nodes
  for (const edge of edges) {
    const fromNode = placedByKey.get(edge.from);
    const toNode = placedByKey.get(edge.to);
    if (!fromNode || !toNode) continue;
    const vec = computeConnectorVector(fromNode, toNode);
    const connector = buildAiObject(
      boardId,
      {
        type: 'connector',
        x: vec.x,
        y: vec.y,
        w: vec.w,
        h: vec.h,
        text: edge.label || '',
        color: '#334155',
      },
      ++curZ,
    );
    creates.push(connector);
  }

  return {
    creates,
    updates: [],
    undoCreates: creates.map((c) => c.id),
    undoUpdates: [],
  };
}

/**
 * Computes a clean editable summary frame + sticky cards on the canvas.
 *
 * @param {object} params
 * @param {string} params.boardId
 * @param {string} params.boardName
 * @param {object} params.summary
 * @param {Array<object>} params.allObjects
 * @returns {{ creates: object[], updates: object[], undoCreates: string[], undoUpdates: object[] }}
 */
export function buildSummaryMutation({ boardId, boardName, summary, allObjects }) {
  const bounds = computeObjectsBounds(allObjects);
  const hasExisting = Array.isArray(allObjects) && allObjects.length > 0;
  const startX = hasExisting ? bounds.maxX + 120 : 120;
  const startY = hasExisting ? bounds.minY : 100;

  let curZ = getMaxZIndex(allObjects);
  const cardW = 300;
  const cardH = 260;
  const gap = 24;
  const padX = 28;
  const padTop = 58;
  const padBottom = 28;

  const cards = [
    {
      title: 'Overview',
      color: '#BFDBFE',
      text: `OVERVIEW\n\n${summary.overview}`,
    },
    {
      title: 'Key Themes',
      color: '#FEF08A',
      text: `KEY THEMES\n\n${summary.keyThemes.length > 0 ? summary.keyThemes.map((t) => `• ${t}`).join('\n') : '• No distinct themes identified yet.'}`,
    },
    {
      title: 'Action Items',
      color: '#BBF7D0',
      text: `ACTION ITEMS\n\n${summary.actionItems.length > 0
        ? summary.actionItems.map((a) => `☐ [${a.priority.toUpperCase()}] ${a.task} (${a.owner})`).join('\n')
        : '☐ No action items captured.'}`,
    },
  ];

  const extraLines = [];
  if (summary.decisions.length > 0) {
    extraLines.push(`DECISIONS\n${summary.decisions.map((d) => `• ${d}`).join('\n')}`);
  }
  if (summary.openQuestions.length > 0) {
    extraLines.push(`OPEN QUESTIONS\n${summary.openQuestions.map((q) => `? ${q}`).join('\n')}`);
  }
  if (extraLines.length > 0) {
    cards.push({
      title: 'Decisions & Questions',
      color: '#FED7AA',
      text: extraLines.join('\n\n'),
    });
  }

  const cols = cards.length <= 2 ? cards.length : 2;
  const rows = Math.ceil(cards.length / cols);
  const frameW = padX * 2 + cols * cardW + (cols - 1) * gap;
  const frameH = padTop + padBottom + rows * cardH + (rows - 1) * gap;

  const creates = [];
  creates.push(
    buildAiObject(
      boardId,
      {
        type: 'frame',
        x: startX,
        y: startY,
        w: frameW,
        h: frameH,
        text: `AI Summary — ${boardName || 'Board'}`,
        color: '#E2E8F0',
        textColor: '#334155',
        isBold: true,
      },
      ++curZ,
    ),
  );

  cards.forEach((card, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    creates.push(
      buildAiObject(
        boardId,
        {
          type: 'sticky',
          x: startX + padX + col * (cardW + gap),
          y: startY + padTop + row * (cardH + gap),
          w: cardW,
          h: cardH,
          text: card.text,
          color: card.color,
          textColor: '#0F172A',
          fontSize: 13,
          textAlign: 'left',
          textVAlign: 'top',
        },
        ++curZ,
      ),
    );
  });

  return {
    creates,
    updates: [],
    undoCreates: creates.map((c) => c.id),
    undoUpdates: [],
  };
}

/**
 * Computes a clean frame + grid of color-coded sticky notes from spoken voice items.
 * Placed beside existing board content so nothing gets overlapped.
 *
 * @param {object} params
 * @param {string} params.boardId
 * @param {string} params.title
 * @param {Array<{text: string, color: string, category: string}>} params.items
 * @param {Array<object>} params.allObjects
 * @returns {{ creates: object[], updates: object[], undoCreates: string[], undoUpdates: object[] }}
 */
export function buildVoiceStickiesMutation({ boardId, title, items, allObjects }) {
  const bounds = computeObjectsBounds(allObjects);
  const hasExisting = Array.isArray(allObjects) && allObjects.length > 0;
  const startX = hasExisting ? bounds.maxX + 120 : 120;
  const startY = hasExisting ? bounds.minY : 100;

  const list = Array.isArray(items) ? items : [];
  const cols = list.length <= 2 ? Math.max(1, list.length) : list.length <= 6 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(list.length / cols));
  const noteW = 220;
  const noteH = 180;
  const gap = 20;
  const padX = 28;
  const padTop = 58;
  const padBottom = 28;

  const frameW = padX * 2 + cols * noteW + (cols - 1) * gap;
  const frameH = padTop + padBottom + rows * noteH + (rows - 1) * gap;

  let curZ = getMaxZIndex(allObjects);
  const creates = [
    buildAiObject(
      boardId,
      {
        type: 'frame',
        x: startX,
        y: startY,
        w: frameW,
        h: frameH,
        text: title || 'Voice Notes',
        color: '#E2E8F0',
        textColor: '#334155',
        isBold: true,
      },
      ++curZ,
    ),
  ];

  list.forEach((item, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const labelPrefix = item.category && item.category.toLowerCase() !== 'idea' && item.category.toLowerCase() !== 'note'
      ? `[${item.category}]\n`
      : '';
    creates.push(
      buildAiObject(
        boardId,
        {
          type: 'sticky',
          x: startX + padX + col * (noteW + gap),
          y: startY + padTop + row * (noteH + gap),
          w: noteW,
          h: noteH,
          text: `${labelPrefix}${item.text}`,
          color: item.color || '#FEF08A',
          textColor: '#0F172A',
          fontSize: 14,
          textAlign: 'left',
          textVAlign: 'top',
        },
        ++curZ,
      ),
    );
  });

  return {
    creates,
    updates: [],
    undoCreates: creates.map((c) => c.id),
    undoUpdates: [],
  };
}

