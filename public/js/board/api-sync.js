// Mirro board module: Real-time Yjs CRDT sync + REST fallback, isolated Undo/Redo wiring, mirror math, styling, and title sync
const fallbackHistory = createUndoManager({
  maxSteps: 50,
  onChange: ({ canUndo, canRedo }) => {
    if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) return;
    undoBtn.disabled = !canEdit || !canUndo;
    redoBtn.disabled = !canEdit || !canRedo;
  },
});

const history = {
  push(action) {
    if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) return;
    fallbackHistory.push(action);
  },
  async undo() {
    const hasLocalUndo = typeof realtimeSync !== 'undefined' && realtimeSync.isActive()
      ? Boolean(realtimeSync.getUndoState?.().canUndo)
      : false;
    if (typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl) {
      const undoneAi = await aiFacilitatorCtrl.tryUndoLatestAi(hasLocalUndo);
      if (undoneAi) return;
    }
    if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
      realtimeSync.undo();
      return;
    }
    await fallbackHistory.undo();
  },
  async redo() {
    if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
      const localRedo = realtimeSync.getUndoState?.().canRedo;
      if (!localRedo && typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl) {
        const redoneAi = await aiFacilitatorCtrl.tryRedoLatestAi();
        if (redoneAi) return;
      }
      realtimeSync.redo();
      return;
    }
    if (typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl) {
      const redoneAi = await aiFacilitatorCtrl.tryRedoLatestAi();
      if (redoneAi) return;
    }
    await fallbackHistory.redo();
  },
  bindShortcuts(onError) {
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        history.undo().catch(onError);
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        history.redo().catch(onError);
      }
    });
  },
  notify() {
    if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) return;
    fallbackHistory.notify();
  },
};
history.bindShortcuts((err) => showToast(err.message || 'Undo/Redo failed'));

function updateSyncStatusBadge(status, label) {
  if (!syncStatusBadge) return;
  syncStatusBadge.hidden = false;
  syncStatusBadge.className = `sync-badge sync-${status}`;
  syncStatusBadge.textContent = label || status;
}

function getActiveDragObjectIds() {
  const activeIds = new Set();
  if (!dragState) return activeIds;
  if (dragState.obj?.id) activeIds.add(dragState.obj.id);
  if (Array.isArray(dragState.items)) {
    for (const item of dragState.items) activeIds.add(item.id);
  }
  return activeIds;
}

function applyRealtimeSnapshot(snapshot, meta = {}) {
  const nextList = (snapshot?.objects || []).map((o) => ({
    ...o,
    x: Number(o.x),
    y: Number(o.y),
    w: Number(o.w),
    h: Number(o.h),
    rotation: normalizeRotation(o.rotation),
    textColor: o.textColor || (o.type === 'frame' ? '#475569' : '#0F172A'),
    fontFamily: o.fontFamily || 'sans',
    fontSize: Number(o.fontSize || 0),
    isBold: Boolean(o.isBold),
    isItalic: Boolean(o.isItalic),
    bgColor: o.bgColor || '',
    flipX: Boolean(o.flipX),
    flipY: Boolean(o.flipY),
    textAlign: o.textAlign || '',
    textVAlign: o.textVAlign || '',
    zIndex: Number(o.zIndex || 0),
  }));

  // Preserve in-progress local drag geometry or active inline editor text against incoming remote ticks
  if (!meta.local) {
    const draggingIds = getActiveDragObjectIds();
    const curById = new Map(objects.map((o) => [o.id, o]));
    for (const nextObj of nextList) {
      const curObj = curById.get(nextObj.id);
      if (!curObj) continue;
      if (draggingIds.has(nextObj.id)) {
        nextObj.x = curObj.x;
        nextObj.y = curObj.y;
        nextObj.w = curObj.w;
        nextObj.h = curObj.h;
        nextObj.rotation = curObj.rotation;
      }
      if (editingId === nextObj.id) {
        nextObj.text = curObj.text;
      }
    }
  }

  objects = nextList;
  sortObjectsByLayer();
  selectedIds = new Set([...selectedIds].filter((id) => objects.some((o) => o.id === id)));

  if (editingId && !objects.some((o) => o.id === editingId) && typeof closeInlineEditor === 'function') {
    closeInlineEditor(false);
  }

  if (snapshot?.bgColor) {
    const normalizedBg = normalizeHex(snapshot.bgColor, '#F8FAFC');
    if (normalizedBg !== boardBgColor) {
      boardBgColor = normalizedBg;
      updateBoardBgUI();
    }
  }

  if (snapshot?.boardName && snapshot.boardName !== currentBoardName && document.activeElement !== boardTitleInput) {
    currentBoardName = snapshot.boardName;
    boardTitleInput.value = currentBoardName;
    document.title = `${currentBoardName} — Mirro`;
  }

  updateSelectionUI();
  scheduleRender();
}

function startRealtimeBoard(board) {
  if (typeof realtimeSync === 'undefined') return;
  const token = typeof getToken === 'function' ? getToken() : null;
  if (!token || !board?.id) return;
  realtimeSync.init({
    boardId: board.id,
    token,
    boardName: board.name || currentBoardName,
    boardBgColor: board.bgColor || boardBgColor,
    initialObjects: objects,
    onStatusChange: updateSyncStatusBadge,
    onUndoStateChange: ({ canUndo, canRedo }) => {
      const aiUndo = typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl ? aiFacilitatorCtrl.hasAnyUndoableAiJob() : false;
      const aiRedo = typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl ? aiFacilitatorCtrl.hasAnyRedoableAiJob() : false;
      undoBtn.disabled = !canEdit || (!canUndo && !aiUndo);
      redoBtn.disabled = !canEdit || (!canRedo && !aiRedo);
    },
    onStateApplied: (snapshot, meta) => {
      if (meta?.local && typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl) {
        aiFacilitatorCtrl.noteLocalEdit();
      }
      applyRealtimeSnapshot(snapshot, meta);
    },
    onPresenceMessage: (msg) => {
      if (typeof handleBoardPresenceMessage === 'function') {
        handleBoardPresenceMessage(msg);
      }
    },
    onAccessChange: (msg) => {
      if (typeof handleBoardAccessChange === 'function') {
        handleBoardAccessChange(msg);
      }
    },
    onCommentEvent: (msg) => {
      if (typeof handleBoardCommentEvent === 'function') {
        handleBoardCommentEvent(msg);
      }
    },
    onAiEvent: (msg) => {
      if (typeof handleBoardAiEvent === 'function') {
        handleBoardAiEvent(msg);
      }
    },
    onNotification: (msg) => {
      if (typeof handleBoardNotificationEvent === 'function') {
        handleBoardNotificationEvent(msg);
      }
    },
    onError: (msg) => {
      showToast(msg);
    },
  });
}

async function refreshBoard() {
  const data = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`);
  objects = (data.objects || []).map((o) => ({
    ...o,
    x: Number(o.x),
    y: Number(o.y),
    w: Number(o.w),
    h: Number(o.h),
    rotation: normalizeRotation(o.rotation),
    textColor: o.textColor || (o.type === 'frame' ? '#475569' : '#0F172A'),
    fontFamily: o.fontFamily || 'sans',
    fontSize: Number(o.fontSize || 0),
    isBold: Boolean(o.isBold),
    isItalic: Boolean(o.isItalic),
    bgColor: o.bgColor || '',
    flipX: Boolean(o.flipX),
    flipY: Boolean(o.flipY),
    textAlign: o.textAlign || '',
    textVAlign: o.textVAlign || '',
    zIndex: Number(o.zIndex || 0),
  }));
  sortObjectsByLayer();
  selectedIds = new Set([...selectedIds].filter((id) => objects.some((o) => o.id === id)));
  updateSelectionUI();
  scheduleRender();
}

async function createObjectApi(payload, recordUndo = true) {
  if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
    const obj = realtimeSync.createObject(payload);
    selectedIds = new Set([obj.id]);
    updateSelectionUI();
    scheduleRender();
    return obj;
  }

  const created = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  const obj = { ...created.object, zIndex: Number(created.object.zIndex || 0) };
  objects.push(obj);
  sortObjectsByLayer();
  selectedIds = new Set([obj.id]);
  updateSelectionUI();
  scheduleRender();

  if (recordUndo) {
    let activeId = obj.id;
    const snapshot = { ...obj };
    history.push({
      undo: async () => {
        await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(activeId)}`, {
          method: 'DELETE',
        });
        objects = objects.filter((o) => o.id !== activeId);
        selectedIds.delete(activeId);
        updateSelectionUI();
        scheduleRender();
      },
      redo: async () => {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`, {
          method: 'POST',
          body: JSON.stringify({
            type: snapshot.type,
            x: snapshot.x,
            y: snapshot.y,
            w: snapshot.w,
            h: snapshot.h,
            text: snapshot.text,
            color: snapshot.color,
            rotation: snapshot.rotation || 0,
            textColor: snapshot.textColor || '#0F172A',
            fontFamily: snapshot.fontFamily || 'sans',
            fontSize: snapshot.fontSize || 0,
            isBold: Boolean(snapshot.isBold),
            isItalic: Boolean(snapshot.isItalic),
            bgColor: snapshot.bgColor || '',
            flipX: Boolean(snapshot.flipX),
            flipY: Boolean(snapshot.flipY),
            textAlign: snapshot.textAlign || '',
            textVAlign: snapshot.textVAlign || '',
            zIndex: Number(snapshot.zIndex || 0),
          }),
        });
        activeId = res.object.id;
        objects.push({ ...res.object, zIndex: Number(res.object.zIndex || 0) });
        sortObjectsByLayer();
        selectedIds = new Set([activeId]);
        updateSelectionUI();
        scheduleRender();
      },
    });
  }
  return obj;
}

async function patchObjectApi(id, patch) {
  if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
    return realtimeSync.patchObject(id, patch);
  }
  const res = await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return res.object;
}

async function batchApi(payload) {
  if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
    return realtimeSync.batchMutate(payload);
  }
  return api(`/api/boards/${encodeURIComponent(boardId)}/objects/batch`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

async function applyBatchStyleUpdate(targets, buildPatch, errLabel = 'Could not update style') {
  if (!canEdit || targets.length === 0) return;
  const before = [];
  const after = [];
  for (const o of targets) {
    const patch = buildPatch(o);
    if (!patch || Object.keys(patch).length === 0) continue;
    const prev = { id: o.id };
    for (const k of Object.keys(patch)) prev[k] = o[k];
    before.push(prev);
    after.push({ id: o.id, ...patch });
    Object.assign(o, patch);
  }
  if (after.length === 0) return;

  updateSelectionUI();
  if (editingId) positionInlineEditor();
  scheduleRender();

  try {
    await batchApi({ updates: after });
    history.push({
      undo: async () => {
        await batchApi({ updates: before });
        for (const item of before) {
          const obj = findObj(item.id);
          if (obj) Object.assign(obj, item);
        }
        updateSelectionUI();
        if (editingId) positionInlineEditor();
        scheduleRender();
      },
      redo: async () => {
        await batchApi({ updates: after });
        for (const item of after) {
          const obj = findObj(item.id);
          if (obj) Object.assign(obj, item);
        }
        updateSelectionUI();
        if (editingId) positionInlineEditor();
        scheduleRender();
      },
    });
  } catch (err) {
    for (const item of before) {
      const obj = findObj(item.id);
      if (obj) Object.assign(obj, item);
    }
    updateSelectionUI();
    if (editingId) positionInlineEditor();
    scheduleRender();
    showToast(err.message || errLabel);
  }
}

async function applyColorToSelection(color) {
  const hex = normalizeHex(color, '#FEF08A');
  const targets = objects.filter((o) => selectedIds.has(o.id));
  await applyBatchStyleUpdate(
    targets,
    (o) => (o.type === 'text' ? { bgColor: hex } : { color: hex }),
    'Could not update color',
  );
}

async function clearTextBgSelection() {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type === 'text');
  await applyBatchStyleUpdate(targets, () => ({ bgColor: '' }), 'Could not clear background');
}

async function applyTextColorToSelection(color) {
  const hex = normalizeHex(color, '#0F172A');
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  await applyBatchStyleUpdate(
    targets,
    (o) => (o.type === 'text' ? { textColor: hex, color: hex } : { textColor: hex }),
    'Could not update text color',
  );
}

async function applyFontToSelection(fontFamily) {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  await applyBatchStyleUpdate(targets, () => ({ fontFamily }), 'Could not update font');
}

async function applyFontSizeToSelection(fontSize) {
  const size = Math.max(0, Math.min(96, Math.round(Number(fontSize) || 0)));
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  await applyBatchStyleUpdate(targets, () => ({ fontSize: size }), 'Could not update font size');
}

async function stepFontSizeSelection(delta) {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  await applyBatchStyleUpdate(
    targets,
    (o) => {
      const base = Number(o.fontSize) >= 10 ? Number(o.fontSize) : getEffectiveFontSize(o);
      return { fontSize: Math.min(96, Math.max(10, Math.round(base + delta))) };
    },
    'Could not change font size',
  );
}

async function toggleBoldSelection() {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  if (targets.length === 0) return;
  const next = !targets.every((o) => Boolean(o.isBold));
  await applyBatchStyleUpdate(targets, () => ({ isBold: next }), 'Could not toggle bold');
}

async function toggleItalicSelection() {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  if (targets.length === 0) return;
  const next = !targets.every((o) => Boolean(o.isItalic));
  await applyBatchStyleUpdate(targets, () => ({ isItalic: next }), 'Could not toggle italic');
}

async function rotateSelectionBy(deltaDeg) {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  await applyBatchStyleUpdate(
    targets,
    (o) => ({ rotation: normalizeRotation(Number(o.rotation || 0) + deltaDeg) }),
    'Could not rotate selection',
  );
}

async function resetSelectionRotation() {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector');
  await applyBatchStyleUpdate(targets, () => ({ rotation: 0 }), 'Could not reset rotation');
}


function computeMirrorUpdatesLocal(axis) {
  const selected = objects.filter((o) => selectedIds.has(o.id));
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
      ? { id: child.id, x: Math.round(2 * fx - child.x - child.w), flipX: !child.flipX }
      : { id: child.id, y: Math.round(2 * fy - child.y - child.h), flipY: !child.flipY };
    if (rot !== 0) patch.rotation = normalizeRotation(-rot);
    patchById.set(child.id, patch);
  }

  const handledByFrame = new Set();
  const topFrames = selectedFrames.filter(
    (f) => !selectedFrames.some((other) => other.id !== f.id && isPointInFrameLocal(f.x + f.w / 2, f.y + f.h / 2, other)),
  );
  for (const frame of topFrames) {
    recordSelfMirror(frame);
    handledByFrame.add(frame.id);
    for (const obj of objects) {
      if (obj.id === frame.id || handledByFrame.has(obj.id)) continue;
      if (isPointInFrameLocal(obj.x + obj.w / 2, obj.y + obj.h / 2, frame)) {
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

async function flipSelection(axis) {
  if (!canEdit || selectedIds.size === 0) return;
  const afterUpdates = computeMirrorUpdatesLocal(axis);
  if (afterUpdates.length === 0) return;

  const beforeUpdates = afterUpdates.map((u) => {
    const cur = findObj(u.id);
    const snap = { id: u.id };
    for (const key of Object.keys(u)) {
      if (key !== 'id') snap[key] = cur[key];
    }
    return snap;
  });

  function applyPatches(patches) {
    const byId = new Map(patches.map((p) => [p.id, p]));
    for (const obj of objects) {
      const p = byId.get(obj.id);
      if (p) Object.assign(obj, p);
    }
    updateSelectionUI();
    scheduleRender();
  }

  applyPatches(afterUpdates);
  try {
    await batchApi({ updates: afterUpdates });
    history.push({
      undo: async () => {
        await batchApi({ updates: beforeUpdates });
        applyPatches(beforeUpdates);
      },
      redo: async () => {
        await batchApi({ updates: afterUpdates });
        applyPatches(afterUpdates);
      },
    });
  } catch (err) {
    applyPatches(beforeUpdates);
    showToast(err.message || 'Could not mirror selection');
  }
}

// ==========================================
// LAYER ORDER (Bring Front / Forward / Backward / Back)
// ==========================================

async function applyBoardBgColor(nextColor) {
  if (!canEdit) return;
  const before = normalizeHex(boardBgColor, '#F8FAFC');
  const after = normalizeHex(nextColor, '#F8FAFC');
  bgPopover.hidden = true;
  if (before === after) return;

  boardBgColor = after;
  updateBoardBgUI();
  scheduleRender();

  if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
    realtimeSync.setBoardBackground(after);
    return;
  }

  try {
    await api(`/api/boards/${encodeURIComponent(boardId)}/background`, {
      method: 'PATCH',
      body: JSON.stringify({ bgColor: after }),
    });
    history.push({
      undo: async () => {
        await api(`/api/boards/${encodeURIComponent(boardId)}/background`, {
          method: 'PATCH',
          body: JSON.stringify({ bgColor: before }),
        });
        boardBgColor = before;
        updateBoardBgUI();
        scheduleRender();
      },
      redo: async () => {
        await api(`/api/boards/${encodeURIComponent(boardId)}/background`, {
          method: 'PATCH',
          body: JSON.stringify({ bgColor: after }),
        });
        boardBgColor = after;
        updateBoardBgUI();
        scheduleRender();
      },
    });
  } catch (err) {
    boardBgColor = before;
    updateBoardBgUI();
    scheduleRender();
    showToast(err.message || 'Could not update background color');
  }
}

async function deleteSelected({ skipConfirm = false } = {}) {
  if (!canEdit || selectedIds.size === 0) return;
  const targets = objects.filter((o) => selectedIds.has(o.id)).map((o) => ({ ...o }));
  if (targets.length === 0) return;

  if (!skipConfirm) {
    const label = targets.length === 1
      ? `Delete this ${targets[0].type === 'sticky' ? 'sticky note' : targets[0].type}?`
      : `Delete ${targets.length} selected objects?`;
    const ok = await confirmDialog({
      title: label,
      message: 'You can restore deleted objects with Undo (Ctrl+Z).',
      confirmText: targets.length === 1 ? 'Delete' : `Delete ${targets.length}`,
    });
    if (!ok) return;
  }

  let currentIds = targets.map((t) => t.id);
  try {
    await batchApi({ deleteIds: currentIds });
    objects = objects.filter((o) => !currentIds.includes(o.id));
    selectedIds.clear();
    updateSelectionUI();
    scheduleRender();

    history.push({
      undo: async () => {
        const restored = [];
        const newIds = [];
        for (const snap of targets) {
          const res = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`, {
            method: 'POST',
            body: JSON.stringify({
              type: snap.type,
              x: snap.x,
              y: snap.y,
              w: snap.w,
              h: snap.h,
              text: snap.text,
              color: snap.color,
              rotation: snap.rotation || 0,
              textColor: snap.textColor || '#0F172A',
              fontFamily: snap.fontFamily || 'sans',
              fontSize: snap.fontSize || 0,
              isBold: Boolean(snap.isBold),
              isItalic: Boolean(snap.isItalic),
              bgColor: snap.bgColor || '',
              flipX: Boolean(snap.flipX),
              flipY: Boolean(snap.flipY),
              textAlign: snap.textAlign || '',
              textVAlign: snap.textVAlign || '',
              zIndex: Number(snap.zIndex || 0),
            }),
          });
          restored.push({ ...res.object, zIndex: Number(res.object.zIndex || 0) });
          newIds.push(res.object.id);
        }
        currentIds = newIds;
        objects.push(...restored);
        sortObjectsByLayer();
        selectedIds = new Set(newIds);
        updateSelectionUI();
        scheduleRender();
      },
      redo: async () => {
        await batchApi({ deleteIds: currentIds });
        objects = objects.filter((o) => !currentIds.includes(o.id));
        for (const id of currentIds) selectedIds.delete(id);
        updateSelectionUI();
        scheduleRender();
      },
    });
  } catch (err) {
    showToast(err.message || 'Could not delete objects');
  }
}

// ==========================================
// INLINE TEXT EDITOR
// ==========================================

async function applyTextAlignSelection(align) {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector' && o.type !== 'frame');
  await applyBatchStyleUpdate(targets, () => ({ textAlign: align }), 'Could not align text');
}

async function applyTextVAlignSelection(valign) {
  const targets = objects.filter((o) => selectedIds.has(o.id) && o.type !== 'connector' && o.type !== 'frame');
  await applyBatchStyleUpdate(targets, () => ({ textVAlign: valign }), 'Could not align text vertically');
}


// Inline board title rename (owner only)
function formatFallbackTitle() {
  const now = new Date();
  const d = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const t = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `Untitled - ${d} ${t}`;
}

async function saveBoardTitle() {
  if (!isOwner) return;
  const trimmed = boardTitleInput.value.trim();
  const nextName = trimmed || formatFallbackTitle();
  boardTitleInput.value = nextName;
  if (nextName === currentBoardName) return;

  try {
    const res = await api(`/api/boards/${encodeURIComponent(boardId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: nextName }),
    });
    currentBoardName = res.board?.name || nextName;
    boardTitleInput.value = currentBoardName;
    document.title = `${currentBoardName} — Mirro`;
    showToast('Board renamed.');
  } catch (err) {
    boardTitleInput.value = currentBoardName;
    showToast(err.message || 'Could not rename board');
  }
}

boardTitleInput.addEventListener('blur', saveBoardTitle);
boardTitleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    boardTitleInput.blur();
  } else if (e.key === 'Escape') {
    boardTitleInput.value = currentBoardName;
    boardTitleInput.blur();
  }
});

