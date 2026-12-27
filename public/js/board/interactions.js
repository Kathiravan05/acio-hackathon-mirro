// Mirro board module: pointer, wheel, zoom, context menu, and drag-state interactions
zoomOutBtn.addEventListener('click', () => zoomAt(zoom / 1.2));
zoomInBtn.addEventListener('click', () => zoomAt(zoom * 1.2));
zoomResetBtn.addEventListener('click', () => zoomAt(1));
zoomFitBtn.addEventListener('click', fitToContent);

viewportEl.addEventListener('wheel', (e) => {
  if (e.target === inlineEditor) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    zoomAt(zoom * factor, e.clientX, e.clientY);
  } else {
    panX -= e.deltaX;
    panY -= e.deltaY;
    if (editingId) positionInlineEditor();
    if (typeof markViewportInteracting === 'function') markViewportInteracting();
    scheduleRender();
  }
}, { passive: false });

// ==========================================
// API & UNDO/REDO HELPERS
// ==========================================

canvas.addEventListener('pointerdown', (e) => {
  if (editingId) closeInlineEditor(true);

  // Clicking an on-canvas "N behind" badge opens the floating stack popover directly
  if (e.button === 0) {
    const badgeHit = hitHiddenBadge(e.clientX, e.clientY);
    if (badgeHit) {
      e.stopPropagation();
      openStackPopover({
        mode: 'badge',
        covererId: badgeHit.covererId,
        objectIds: [badgeHit.covererId, ...badgeHit.hiddenIds],
        anchorX: badgeHit.x + badgeHit.w / 2,
        anchorY: badgeHit.y + badgeHit.h,
      });
      return;
    }
  }
  if (stackPopoverState) closeStackPopover();

  // Clicking an on-canvas comment pin/badge opens its thread directly (for all roles)
  if (e.button === 0 && typeof hitCommentBadge === 'function') {
    const cHit = hitCommentBadge(e.clientX, e.clientY);
    if (cHit && typeof openCommentFromCanvas === 'function') {
      e.stopPropagation();
      openCommentFromCanvas(cHit);
      return;
    }
  }

  const pt = screenToWorld(e.clientX, e.clientY);

  // Pan via Hand tool, Space+drag, middle button, or viewer/commenter mode
  if (e.button === 1 || spaceHeld || activeTool === 'hand' || (!canEdit && e.button === 0)) {
    dragState = {
      mode: 'pan',
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: panX,
      startPanY: panY,
      movedDist: 0,
    };
    canvas.setPointerCapture(e.pointerId);
    updateCursor();
    return;
  }

  if (e.button !== 0 || !canEdit) return;

  // Creating a new object with one of the 7 tools
  if (activeTool !== 'select') {
    const def = DEFAULT_STYLE[activeTool] || DEFAULT_STYLE.sticky;
    dragState = {
      mode: 'create',
      tool: activeTool,
      startX: pt.x,
      startY: pt.y,
      curX: pt.x,
      curY: pt.y,
      preview: {
        id: '__preview__',
        type: activeTool,
        x: pt.x,
        y: pt.y,
        w: activeTool === 'connector' ? 1 : def.w,
        h: activeTool === 'connector' ? 1 : def.h,
        text: def.text,
        color: def.color,
        rotation: 0,
        textColor: def.textColor,
        fontFamily: def.fontFamily,
        fontSize: def.fontSize,
        isBold: def.isBold,
        isItalic: def.isItalic,
        bgColor: def.bgColor,
        flipX: false,
        flipY: false,
      },
    };
    canvas.setPointerCapture(e.pointerId);
    scheduleRender();
    return;
  }

  // Rotate / resize / connector endpoint handle check
  const handle = hitHandle(pt.x, pt.y);
  if (handle) {
    dragState = {
      mode: handle.mode,
      obj: handle.obj,
      startX: pt.x,
      startY: pt.y,
      before: {
        x: handle.obj.x,
        y: handle.obj.y,
        w: handle.obj.w,
        h: handle.obj.h,
        rotation: normalizeRotation(handle.obj.rotation),
      },
    };
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  // Hit an existing object? (Alt+Click cycles through overlapping objects behind cursor)
  const hits = hitObjectsAt(pt.x, pt.y);
  if (hits.length > 0) {
    let hit = hits[0];
    if (e.altKey && hits.length > 1) {
      const curId = selectedIds.size === 1 ? [...selectedIds][0] : null;
      const curIdx = curId ? hits.findIndex((o) => o.id === curId) : -1;
      const nextIdx = (curIdx + 1) % hits.length;
      hit = hits[nextIdx];
      selectedIds = new Set([hit.id]);
      updateSelectionUI();
      scheduleRender();
      const lbl = TYPE_LABELS[hit.type] || hit.type;
      showToast(`Selected ${lbl} (${nextIdx + 1} of ${hits.length})`);
      return;
    }
    if (e.shiftKey) {
      if (selectedIds.has(hit.id)) selectedIds.delete(hit.id);
      else selectedIds.add(hit.id);
      updateSelectionUI();
      scheduleRender();
      return;
    }
    if (!selectedIds.has(hit.id)) {
      selectedIds = new Set([hit.id]);
    }
    const items = objects
      .filter((o) => selectedIds.has(o.id))
      .map((o) => ({ id: o.id, x: o.x, y: o.y }));
    dragState = {
      mode: 'move',
      startX: pt.x,
      startY: pt.y,
      items,
      moved: false,
    };
    updateSelectionUI();
    canvas.setPointerCapture(e.pointerId);
    scheduleRender();
    return;
  }

  // Empty canvas drag -> marquee multi-select box
  if (!e.shiftKey) selectedIds.clear();
  dragState = {
    mode: 'marquee',
    startX: pt.x,
    startY: pt.y,
    curX: pt.x,
    curY: pt.y,
    baseSelection: new Set(selectedIds),
  };
  updateSelectionUI();
  canvas.setPointerCapture(e.pointerId);
  scheduleRender();
});

canvas.addEventListener('pointermove', (e) => {
  const hoverPt = screenToWorld(e.clientX, e.clientY);
  if (typeof emitPresenceCursor === 'function') {
    emitPresenceCursor(hoverPt.x, hoverPt.y);
  }
  if (!dragState) {
    const badgeHit = hitHiddenBadge(e.clientX, e.clientY);
    const nextCovererId = badgeHit ? badgeHit.covererId : null;
    if (nextCovererId !== hoveredBadgeCovererId) {
      hoveredBadgeCovererId = nextCovererId;
      updateCursor();
      scheduleRender();
    }
    return;
  }
  if (dragState.mode === 'pan') {
    const dx = e.clientX - dragState.startClientX;
    const dy = e.clientY - dragState.startClientY;
    dragState.movedDist = Math.max(dragState.movedDist || 0, Math.hypot(dx, dy));
    panX = dragState.startPanX + dx;
    panY = dragState.startPanY + dy;
    if (typeof markViewportInteracting === 'function') markViewportInteracting();
    scheduleRender();
    return;
  }

  const pt = hoverPt;

  if (dragState.mode === 'move') {
    const dx = pt.x - dragState.startX;
    const dy = pt.y - dragState.startY;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) dragState.moved = true;
    const movedObjs = [];
    for (const item of dragState.items) {
      const obj = findObj(item.id);
      if (obj) {
        obj.x = Math.round(item.x + dx);
        obj.y = Math.round(item.y + dy);
        movedObjs.push(obj);
      }
    }
    if (dragState.moved && typeof emitPresenceTransform === 'function') {
      emitPresenceTransform(movedObjs);
    }
    scheduleRender();
    return;
  }

  if (dragState.mode === 'rotate') {
    const obj = dragState.obj;
    const cx = obj.x + obj.w / 2;
    const cy = obj.y + obj.h / 2;
    let deg = (Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI + 90;
    if (e.shiftKey) {
      deg = Math.round(deg / 15) * 15;
    }
    obj.rotation = normalizeRotation(deg);
    updateSelectionUI();
    if (typeof emitPresenceTransform === 'function') {
      emitPresenceTransform([obj]);
    }
    scheduleRender();
    return;
  }

  if (dragState.mode === 'resize') {
    const obj = dragState.obj;
    const before = dragState.before;
    const rot = normalizeRotation(before.rotation);
    if (rot === 0) {
      const sized = normalizeSize(obj.type, before.w + (pt.x - dragState.startX), before.h + (pt.y - dragState.startY));
      obj.w = sized.w;
      obj.h = sized.h;
    } else {
      // Resize in local unrotated axes while keeping rotated top-left corner anchored
      const rad = (rot * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const dx = pt.x - dragState.startX;
      const dy = pt.y - dragState.startY;
      const localDw = dx * cos + dy * sin;
      const localDh = -dx * sin + dy * cos;
      const sized = normalizeSize(obj.type, before.w + localDw, before.h + localDh);
      const origCx = before.x + before.w / 2;
      const origCy = before.y + before.h / 2;
      const topLeftWx = origCx + (-before.w / 2) * cos - (-before.h / 2) * sin;
      const topLeftWy = origCy + (-before.w / 2) * sin + (-before.h / 2) * cos;
      const newCx = topLeftWx + (sized.w / 2) * cos - (sized.h / 2) * sin;
      const newCy = topLeftWy + (sized.w / 2) * sin + (sized.h / 2) * cos;
      obj.x = Math.round(newCx - sized.w / 2);
      obj.y = Math.round(newCy - sized.h / 2);
      obj.w = sized.w;
      obj.h = sized.h;
    }
    if (typeof emitPresenceTransform === 'function') {
      emitPresenceTransform([obj]);
    }
    scheduleRender();
    return;
  }

  if (dragState.mode === 'conn-start') {
    const obj = dragState.obj;
    const endX = dragState.before.x + dragState.before.w;
    const endY = dragState.before.y + dragState.before.h;
    obj.x = Math.round(pt.x);
    obj.y = Math.round(pt.y);
    obj.w = Math.round(endX - obj.x);
    obj.h = Math.round(endY - obj.y);
    if (typeof emitPresenceTransform === 'function') {
      emitPresenceTransform([obj]);
    }
    scheduleRender();
    return;
  }

  if (dragState.mode === 'conn-end') {
    const obj = dragState.obj;
    obj.w = Math.round(pt.x - dragState.before.x);
    obj.h = Math.round(pt.y - dragState.before.y);
    if (typeof emitPresenceTransform === 'function') {
      emitPresenceTransform([obj]);
    }
    scheduleRender();
    return;
  }

  if (dragState.mode === 'marquee') {
    dragState.curX = pt.x;
    dragState.curY = pt.y;
    const minX = Math.min(dragState.startX, dragState.curX);
    const minY = Math.min(dragState.startY, dragState.curY);
    const maxX = Math.max(dragState.startX, dragState.curX);
    const maxY = Math.max(dragState.startY, dragState.curY);
    const nextSel = new Set(dragState.baseSelection);
    for (const obj of objects) {
      const b = getBounds(obj);
      if (b.maxX >= minX && b.minX <= maxX && b.maxY >= minY && b.minY <= maxY) {
        nextSel.add(obj.id);
      }
    }
    selectedIds = nextSel;
    scheduleRender();
    return;
  }

  if (dragState.mode === 'create') {
    dragState.curX = pt.x;
    dragState.curY = pt.y;
    const t = dragState.tool;
    if (t === 'connector') {
      dragState.preview.x = Math.round(dragState.startX);
      dragState.preview.y = Math.round(dragState.startY);
      dragState.preview.w = Math.round(pt.x - dragState.startX);
      dragState.preview.h = Math.round(pt.y - dragState.startY);
    } else {
      dragState.preview.x = Math.round(Math.min(dragState.startX, pt.x));
      dragState.preview.y = Math.round(Math.min(dragState.startY, pt.y));
      dragState.preview.w = Math.max(20, Math.round(Math.abs(pt.x - dragState.startX)));
      dragState.preview.h = Math.max(20, Math.round(Math.abs(pt.y - dragState.startY)));
    }
    scheduleRender();
  }
});

async function finishDrag() {
  if (!dragState) return;
  const st = dragState;
  dragState = null;
  updateCursor();

  if (st.mode === 'pan') {
    // Plain click (not a drag) on an object opens that object's comments for commenter (or viewer if it has comments)
    if (!canEdit && (st.movedDist || 0) < 5 && typeof openCommentFromCanvas === 'function') {
      const pt = screenToWorld(st.startClientX, st.startClientY);
      const hits = hitObjectsAt(pt.x, pt.y);
      const targetObj = hits.length > 0 ? hits[0] : null;
      if (targetObj) {
        const pinSummary = typeof getCommentPinSummary === 'function' ? getCommentPinSummary() : null;
        const hasOpenComments = Boolean(pinSummary?.byObject?.has(targetObj.id));
        if (canComment || hasOpenComments) {
          openCommentFromCanvas({
            objectId: targetObj.id,
            label: `Pinned to ${TYPE_LABELS[targetObj.type] || targetObj.type}`,
            focusComposer: canComment,
          });
        }
      }
    }
    return;
  }

  if (st.mode === 'marquee') {
    updateSelectionUI();
    scheduleRender();
    return;
  }

  if (st.mode === 'move') {
    if (!st.moved) {
      if (typeof clearPresenceTransform === 'function') clearPresenceTransform();
      return;
    }
    const before = st.items.map((it) => ({ id: it.id, x: it.x, y: it.y }));
    const after = st.items.map((it) => {
      const obj = findObj(it.id);
      return { id: it.id, x: obj ? obj.x : it.x, y: obj ? obj.y : it.y };
    });
    try {
      await batchApi({ updates: after });
      history.push({
        undo: async () => {
          await batchApi({ updates: before });
          for (const u of before) {
            const o = findObj(u.id);
            if (o) { o.x = u.x; o.y = u.y; }
          }
          scheduleRender();
        },
        redo: async () => {
          await batchApi({ updates: after });
          for (const u of after) {
            const o = findObj(u.id);
            if (o) { o.x = u.x; o.y = u.y; }
          }
          scheduleRender();
        },
      });
    } catch (err) {
      for (const u of before) {
        const o = findObj(u.id);
        if (o) { o.x = u.x; o.y = u.y; }
      }
      scheduleRender();
      showToast(err.message || 'Could not save position');
    } finally {
      if (typeof clearPresenceTransform === 'function') clearPresenceTransform();
    }
    return;
  }

  if (st.mode === 'rotate') {
    const obj = st.obj;
    const beforeRot = normalizeRotation(st.before.rotation);
    const afterRot = normalizeRotation(obj.rotation);
    if (beforeRot === afterRot) {
      if (typeof clearPresenceTransform === 'function') clearPresenceTransform();
      scheduleRender();
      return;
    }
    try {
      await patchObjectApi(obj.id, { rotation: afterRot });
      history.push({
        undo: async () => {
          await patchObjectApi(obj.id, { rotation: beforeRot });
          const cur = findObj(obj.id);
          if (cur) cur.rotation = beforeRot;
          updateSelectionUI();
          scheduleRender();
        },
        redo: async () => {
          await patchObjectApi(obj.id, { rotation: afterRot });
          const cur = findObj(obj.id);
          if (cur) cur.rotation = afterRot;
          updateSelectionUI();
          scheduleRender();
        },
      });
    } catch (err) {
      obj.rotation = beforeRot;
      updateSelectionUI();
      scheduleRender();
      showToast(err.message || 'Could not save rotation');
    } finally {
      if (typeof clearPresenceTransform === 'function') clearPresenceTransform();
    }
    return;
  }

  if (st.mode === 'resize' || st.mode === 'conn-start' || st.mode === 'conn-end') {
    const obj = st.obj;
    const before = { x: st.before.x, y: st.before.y, w: st.before.w, h: st.before.h };
    const sized = normalizeSize(obj.type, obj.w, obj.h);
    obj.w = sized.w;
    obj.h = sized.h;
    const after = { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
    if (
      before.x === after.x &&
      before.y === after.y &&
      before.w === after.w &&
      before.h === after.h
    ) {
      if (typeof clearPresenceTransform === 'function') clearPresenceTransform();
      scheduleRender();
      return;
    }
    try {
      await patchObjectApi(obj.id, after);
      history.push({
        undo: async () => {
          await patchObjectApi(obj.id, before);
          const cur = findObj(obj.id);
          if (cur) Object.assign(cur, before);
          scheduleRender();
        },
        redo: async () => {
          await patchObjectApi(obj.id, after);
          const cur = findObj(obj.id);
          if (cur) Object.assign(cur, after);
          scheduleRender();
        },
      });
    } catch (err) {
      Object.assign(obj, before);
      scheduleRender();
      showToast(err.message || 'Could not save size');
    } finally {
      if (typeof clearPresenceTransform === 'function') clearPresenceTransform();
    }
    return;
  }

  if (st.mode === 'create') {
    const t = st.tool;
    const def = DEFAULT_STYLE[t] || DEFAULT_STYLE.sticky;
    const dx = Math.abs(st.curX - st.startX);
    const dy = Math.abs(st.curY - st.startY);
    let payload;
    if (dx < 14 && dy < 14) {
      // Single click places default size centered at click
      payload = {
        type: t,
        x: Math.round(t === 'connector' ? st.startX : st.startX - def.w / 2),
        y: Math.round(t === 'connector' ? st.startY : st.startY - def.h / 2),
        w: def.w,
        h: def.h,
        text: def.text,
        color: def.color,
        rotation: 0,
        textColor: def.textColor,
        fontFamily: def.fontFamily,
        fontSize: def.fontSize,
        isBold: def.isBold,
        isItalic: def.isItalic,
        bgColor: def.bgColor,
        flipX: false,
        flipY: false,
      };
    } else {
      const sized = normalizeSize(t, st.preview.w, st.preview.h);
      payload = {
        type: t,
        x: st.preview.x,
        y: st.preview.y,
        w: sized.w,
        h: sized.h,
        text: def.text,
        color: def.color,
        rotation: 0,
        textColor: def.textColor,
        fontFamily: def.fontFamily,
        fontSize: def.fontSize,
        isBold: def.isBold,
        isItalic: def.isItalic,
        bgColor: def.bgColor,
        flipX: false,
        flipY: false,
      };
    }

    setTool('select');
    scheduleRender();
    try {
      const created = await createObjectApi(payload, true);
      if (t === 'sticky' || t === 'text' || t === 'frame') {
        openInlineEditor(created);
      }
    } catch (err) {
      showToast(err.message || 'Could not create object');
    }
  }
}

canvas.addEventListener('pointerup', finishDrag);
canvas.addEventListener('pointercancel', finishDrag);
canvas.addEventListener('pointerleave', () => {
  if (typeof clearPresenceCursor === 'function') {
    clearPresenceCursor();
  }
  if (hoveredBadgeCovererId) {
    hoveredBadgeCovererId = null;
    updateCursor();
    scheduleRender();
  }
});
canvas.addEventListener('contextmenu', (e) => {
  const pt = screenToWorld(e.clientX, e.clientY);
  const hits = hitObjectsAt(pt.x, pt.y);
  if (hits.length === 0) return;
  e.preventDefault();
  const rect = viewportEl.getBoundingClientRect();
  openStackPopover({
    mode: 'point',
    wx: pt.x,
    wy: pt.y,
    anchorX: e.clientX - rect.left,
    anchorY: e.clientY - rect.top,
  });
});

canvas.addEventListener('dblclick', (e) => {
  if (!canEdit) return;
  const pt = screenToWorld(e.clientX, e.clientY);
  const hit = hitObject(pt.x, pt.y);
  if (hit && hit.type !== 'connector') {
    selectedIds = new Set([hit.id]);
    updateSelectionUI();
    openInlineEditor(hit);
  }
});

// ==========================================
// TOOLBAR, KEYBOARD & HEADER ACTIONS
// ==========================================
