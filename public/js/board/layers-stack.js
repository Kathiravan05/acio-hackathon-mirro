// Mirro board module: layer tier sorting, hidden-object detection, layers panel, and stack popover
function getLayerTier(obj) {
  if (obj?.type === 'frame') return 'frame';
  if (obj?.type === 'connector') return 'connector';
  return 'shape';
}

function sortObjectsByLayer() {
  objects.sort((a, b) => Number(a.zIndex || 0) - Number(b.zIndex || 0));
}

function computeLayerUpdates(action) {
  if (selectedIds.size === 0 || !['front', 'forward', 'backward', 'back'].includes(action)) {
    return [];
  }
  const tiers = { frame: [], shape: [], connector: [] };
  for (const obj of objects) {
    tiers[getLayerTier(obj)].push(obj);
  }
  const updates = [];
  for (const tierName of ['frame', 'shape', 'connector']) {
    const list = tiers[tierName].slice().sort((a, b) => Number(a.zIndex || 0) - Number(b.zIndex || 0));
    if (!list.some((o) => selectedIds.has(o.id)) || list.length <= 1) continue;

    const next = list.slice();
    if (action === 'front') {
      const rest = next.filter((o) => !selectedIds.has(o.id));
      const picked = next.filter((o) => selectedIds.has(o.id));
      next.length = 0;
      next.push(...rest, ...picked);
    } else if (action === 'back') {
      const picked = next.filter((o) => selectedIds.has(o.id));
      const rest = next.filter((o) => !selectedIds.has(o.id));
      next.length = 0;
      next.push(...picked, ...rest);
    } else if (action === 'forward') {
      for (let i = next.length - 2; i >= 0; i--) {
        if (selectedIds.has(next[i].id) && !selectedIds.has(next[i + 1].id)) {
          [next[i], next[i + 1]] = [next[i + 1], next[i]];
        }
      }
    } else if (action === 'backward') {
      for (let i = 1; i < next.length; i++) {
        if (selectedIds.has(next[i].id) && !selectedIds.has(next[i - 1].id)) {
          [next[i], next[i - 1]] = [next[i - 1], next[i]];
        }
      }
    }

    const orderChanged = next.some((o, i) => o.id !== list[i].id);
    if (!orderChanged) continue;

    next.forEach((o, idx) => {
      if (Number(o.zIndex || 0) !== idx) {
        updates.push({ id: o.id, zIndex: idx });
      }
    });
  }
  return updates;
}

function applyLocalLayerUpdates(updates) {
  const byId = new Map(updates.map((u) => [u.id, Number(u.zIndex || 0)]));
  for (const obj of objects) {
    if (byId.has(obj.id)) {
      obj.zIndex = byId.get(obj.id);
    }
  }
  sortObjectsByLayer();
  updateSelectionUI();
  scheduleRender();
}

async function arrangeSelection(action) {
  if (!canEdit || selectedIds.size === 0) return;
  const afterUpdates = computeLayerUpdates(action);
  if (afterUpdates.length === 0) return;

  const beforeUpdates = afterUpdates.map((u) => {
    const cur = findObj(u.id);
    return { id: u.id, zIndex: Number(cur?.zIndex || 0) };
  });

  applyLocalLayerUpdates(afterUpdates);
  try {
    await batchApi({ updates: afterUpdates });
    history.push({
      undo: async () => {
        await batchApi({ updates: beforeUpdates });
        applyLocalLayerUpdates(beforeUpdates);
      },
      redo: async () => {
        await batchApi({ updates: afterUpdates });
        applyLocalLayerUpdates(afterUpdates);
      },
    });
  } catch (err) {
    applyLocalLayerUpdates(beforeUpdates);
    showToast(err.message || 'Could not reorder layer');
  }
}

function getFrontToBackObjects() {
  const byZ = (a, b) => Number(a.zIndex || 0) - Number(b.zIndex || 0);
  return [
    ...objects.filter((o) => o.type === 'connector').sort(byZ).reverse(),
    ...objects.filter((o) => o.type !== 'frame' && o.type !== 'connector').sort(byZ).reverse(),
    ...objects.filter((o) => o.type === 'frame').sort(byZ).reverse(),
  ];
}

function getHiddenObjectGroupsLocal() {
  const frontToBack = getFrontToBackObjects();
  const opaqueCoverers = [];
  const groupMap = new Map();
  for (const obj of frontToBack) {
    const b = getBounds(obj);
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
      || (obj.type === 'text' && Boolean(obj.bgColor));
    if (isOpaque) opaqueCoverers.push({ id: obj.id, bounds: b });
  }
  return Array.from(groupMap.entries()).map(([covererId, hiddenIds]) => ({ covererId, hiddenIds }));
}

function getHiddenObjectIdsLocal() {
  const hidden = new Set();
  for (const group of getHiddenObjectGroupsLocal()) {
    for (const id of group.hiddenIds) hidden.add(id);
  }
  return hidden;
}

function closeStackPopover() {
  if (!stackPopover) return;
  stackPopover.hidden = true;
  stackPopoverState = null;
  if (hoveredLayerId) {
    hoveredLayerId = null;
    scheduleRender();
  }
}

function openStackPopover(state) {
  if (!stackPopover) return;
  stackPopoverState = state;
  stackPopover.hidden = false;
  refreshStackPopover();

  const rect = viewportEl.getBoundingClientRect();
  const popW = 262;
  const popH = Math.min(290, stackPopover.offsetHeight || 190);
  let left = state.anchorX + 8;
  let top = state.anchorY + 8;
  if (left + popW > rect.width - 10) left = Math.max(10, state.anchorX - popW - 6);
  if (top + popH > rect.height - 10) top = Math.max(10, rect.height - popH - 10);
  stackPopover.style.left = `${Math.round(left)}px`;
  stackPopover.style.top = `${Math.round(top)}px`;
  scheduleRender();
}

function buildLayerRowElement(obj, ordered, hiddenIds, { onSelect } = {}) {
  const isHidden = hiddenIds.has(obj.id);
  const row = document.createElement('div');
  row.className = 'layer-row';
  if (selectedIds.has(obj.id)) row.classList.add('selected');
  if (isHidden) row.classList.add('is-hidden-obj');

  const swatch = document.createElement('span');
  swatch.className = 'layer-swatch';
  swatch.style.background = obj.type === 'text'
    ? (obj.bgColor || obj.textColor || '#0F172A')
    : (obj.color || '#E2E8F0');
  row.appendChild(swatch);

  const info = document.createElement('div');
  info.className = 'layer-info';

  const nameLine = document.createElement('div');
  nameLine.className = 'layer-name-line';
  const nameEl = document.createElement('span');
  nameEl.className = 'layer-name';
  const snippet = String(obj.text || '').replace(/\s+/g, ' ').trim();
  const typeLabel = TYPE_LABELS[obj.type] || obj.type;
  nameEl.textContent = snippet ? snippet.slice(0, 24) : typeLabel;
  nameLine.appendChild(nameEl);

  if (isHidden) {
    const badge = document.createElement('span');
    badge.className = 'layer-hidden-tag';
    badge.textContent = 'Hidden';
    nameLine.appendChild(badge);
  }
  info.appendChild(nameLine);

  const meta = document.createElement('span');
  meta.className = 'layer-type';
  meta.textContent = snippet ? typeLabel : `${Math.abs(Math.round(obj.w))} × ${Math.abs(Math.round(obj.h))}`;
  info.appendChild(meta);
  row.appendChild(info);

  if (canEdit) {
    const actions = document.createElement('div');
    actions.className = 'layer-actions';
    const tierItems = ordered.filter((o) => getLayerTier(o) === getLayerTier(obj));
    const idxInTier = tierItems.findIndex((o) => o.id === obj.id);

    const mkBtn = (label, title, action, disabled) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'layer-act-btn';
      b.textContent = label;
      b.title = title;
      b.disabled = disabled;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedIds = new Set([obj.id]);
        arrangeSelection(action);
      });
      return b;
    };
    actions.appendChild(mkBtn('⤒', 'Bring to front', 'front', idxInTier === 0));
    actions.appendChild(mkBtn('↑', 'Bring forward', 'forward', idxInTier === 0));
    actions.appendChild(mkBtn('↓', 'Send backward', 'backward', idxInTier === tierItems.length - 1));
    row.appendChild(actions);
  }

  row.addEventListener('mouseenter', () => {
    hoveredLayerId = obj.id;
    scheduleRender();
  });
  row.addEventListener('mouseleave', () => {
    if (hoveredLayerId === obj.id) {
      hoveredLayerId = null;
      scheduleRender();
    }
  });
  row.addEventListener('click', () => {
    selectedIds = new Set([obj.id]);
    panToObjectIfOffscreen(obj);
    if (onSelect) onSelect(obj);
    updateSelectionUI();
    scheduleRender();
  });

  return row;
}

function refreshStackPopover() {
  if (!stackPopover || !stackPopoverState || stackPopover.hidden) return;
  const ordered = getFrontToBackObjects();
  const hiddenGroups = getHiddenObjectGroupsLocal();
  const hiddenIds = new Set();
  for (const g of hiddenGroups) {
    for (const id of g.hiddenIds) hiddenIds.add(id);
  }

  let list = [];
  if (stackPopoverState.mode === 'badge') {
    const coverer = findObj(stackPopoverState.covererId);
    const group = hiddenGroups.find((g) => g.covererId === stackPopoverState.covererId);
    if (!coverer) {
      closeStackPopover();
      return;
    }
    if (group && group.hiddenIds.length > 0) {
      const idSet = new Set([coverer.id, ...group.hiddenIds]);
      list = ordered.filter((o) => idSet.has(o.id));
      stackPopoverTitle.textContent = `${group.hiddenIds.length} hidden behind this`;
    } else {
      // Keep the items from the original snapshot visible for one click after bringing to front
      const fallbackIds = new Set(stackPopoverState.objectIds || [coverer.id]);
      list = ordered.filter((o) => fallbackIds.has(o.id));
      stackPopoverTitle.textContent = 'No objects hidden here';
    }
    stackPopoverState.objectIds = list.map((o) => o.id);
  } else {
    list = hitObjectsAt(stackPopoverState.wx, stackPopoverState.wy);
    // Keep front-to-back ordering aligned with zIndex
    const hitSet = new Set(list.map((o) => o.id));
    list = ordered.filter((o) => hitSet.has(o.id));
    if (list.length === 0) {
      closeStackPopover();
      return;
    }
    stackPopoverTitle.textContent = list.length > 1
      ? `Stacked here (${list.length})`
      : (TYPE_LABELS[list[0].type] || list[0].type);
  }

  stackPopoverList.innerHTML = '';
  for (const obj of list) {
    stackPopoverList.appendChild(
      buildLayerRowElement(obj, ordered, hiddenIds, {
        onSelect: () => closeStackPopover(),
      }),
    );
  }
}


function updateLayersUI() {
  if (!layersHiddenBadge || !layersList || !layersPanel) return;
  const hiddenIds = getHiddenObjectIdsLocal();
  if (hiddenIds.size > 0) {
    layersHiddenBadge.hidden = false;
    layersHiddenBadge.textContent = String(hiddenIds.size);
    layersBtn.title = `${hiddenIds.size} object${hiddenIds.size === 1 ? ' is' : 's are'} hidden behind another object — click to view Layers`;
  } else {
    layersHiddenBadge.hidden = true;
    layersBtn.title = 'Show/hide layers panel (find hidden objects)';
  }
  if (stackPopoverState && !stackPopover.hidden) {
    refreshStackPopover();
  }
  if (layersPanel.hidden) return;

  const ordered = getFrontToBackObjects();
  layersList.innerHTML = '';
  if (ordered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'layers-empty';
    empty.textContent = 'No objects on this board yet.';
    layersList.appendChild(empty);
    return;
  }

  for (const obj of ordered) {
    layersList.appendChild(buildLayerRowElement(obj, ordered, hiddenIds));
  }
}

