// Mirro board module: toolbar UI, keyboard shortcuts, modal wiring, access denied state, and boot init
function setTool(nextTool) {
  if (!canEdit && nextTool !== 'select' && nextTool !== 'hand') return;
  activeTool = nextTool;
  for (const btn of toolRail.querySelectorAll('.rail-btn')) {
    btn.classList.toggle('active', btn.dataset.tool === nextTool);
  }
  canvasHint.textContent = canEdit
    ? (TOOL_HINTS[nextTool] || '')
    : (canComment ? 'Commenter · Click any object to comment or reply · Drag to pan' : 'Read-only · Drag to pan · Ctrl+Wheel to zoom');
  updateCursor();
}

function updateSelectionUI() {
  zoomResetBtn.textContent = `${Math.round(zoom * 100)}%`;
  if (!canEdit || selectedIds.size === 0) {
    selectionBar.hidden = true;
    updateLayersUI();
    if (typeof emitPresenceSelection === 'function') emitPresenceSelection();
    if (typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl) aiFacilitatorCtrl.updateSelectionSummary();
    return;
  }
  const selected = objects.filter((o) => selectedIds.has(o.id));
  if (selected.length === 0) {
    selectedIds.clear();
    selectionBar.hidden = true;
    updateLayersUI();
    if (typeof emitPresenceSelection === 'function') emitPresenceSelection();
    if (typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl) aiFacilitatorCtrl.updateSelectionSummary();
    return;
  }
  selectionBar.hidden = false;
  selectionLabel.textContent = selected.length === 1
    ? (TYPE_LABELS[selected[0].type] || selected[0].type)
    : `${selected.length} selected`;

  const single = selected.length === 1 ? selected[0] : null;
  const hasTextObj = selected.some((o) => o.type !== 'connector');
  const onlyTextObjs = selected.every((o) => o.type === 'text');

  fillGroup.hidden = false;
  fillGroupTag.textContent = onlyTextObjs ? 'Bg' : 'Fill';
  clearTextBgBtn.hidden = !onlyTextObjs || !(single ? Boolean(single.bgColor) : selected.some((o) => Boolean(o.bgColor)));
  textColorGroup.hidden = !hasTextObj;
  const hasAlignableObj = selected.some((o) => o.type !== 'connector' && o.type !== 'frame');
  fontGroup.hidden = !hasTextObj;
  alignGroup.hidden = !hasAlignableObj;
  transformGroup.hidden = false;
  rotateStepBtn.hidden = !hasTextObj;

  editSelectedBtn.style.display = single && single.type !== 'connector' ? '' : 'none';
  const isEditingSingle = Boolean(single && editingId === single.id);
  editSelectedBtn.classList.toggle('active', isEditingSingle);
  if (isEditingSingle) {
    editSelectedBtn.textContent = 'Done';
    editSelectedBtn.title = 'Finish editing text (Ctrl+Enter or click outside)';
  } else if (single && single.type === 'frame') {
    editSelectedBtn.textContent = 'Rename';
    editSelectedBtn.title = 'Rename frame (Enter)';
  } else {
    editSelectedBtn.textContent = 'Edit';
    editSelectedBtn.title = 'Edit text (Enter)';
  }

  const currentFill = single
    ? (onlyTextObjs && single.bgColor ? normalizeHex(single.bgColor, '#FEF08A') : (onlyTextObjs ? '' : normalizeHex(single.color, '#FEF08A')))
    : '';
  for (const dot of colorPalette.querySelectorAll('.color-dot')) {
    dot.classList.toggle('active', Boolean(currentFill) && dot.dataset.color === currentFill);
  }
  if (currentFill) {
    fillColorPicker.value = currentFill;
  }

  const currentTextColor = single ? normalizeHex(getEffectiveTextColor(single), '#0F172A') : '';
  for (const dot of textColorPalette.querySelectorAll('.color-dot')) {
    dot.classList.toggle('active', dot.dataset.color === currentTextColor);
  }
  if (single && hasTextObj) {
    textColorPicker.value = currentTextColor;
    fontFamilySelect.value = single.fontFamily || 'sans';
    const curSize = Number(single.fontSize || 0);
    // Keep custom stepped font sizes visible in select
    let opt = [...fontSizeSelect.options].find((o) => Number(o.value) === curSize);
    if (!opt && curSize >= 10) {
      opt = document.createElement('option');
      opt.value = String(curSize);
      opt.textContent = String(curSize);
      opt.dataset.custom = '1';
      fontSizeSelect.appendChild(opt);
    }
    fontSizeSelect.value = String(curSize);
    boldBtn.classList.toggle('active', Boolean(single.isBold));
    italicBtn.classList.toggle('active', Boolean(single.isItalic));
    flipXBtn.classList.toggle('active', Boolean(single.flipX));
    flipYBtn.classList.toggle('active', Boolean(single.flipY));
    const hAlign = getEffectiveTextAlign(single);
    const vAlign = getEffectiveTextVAlign(single);
    alignLeftBtn.classList.toggle('active', hAlign === 'left');
    alignCenterBtn.classList.toggle('active', hAlign === 'center');
    alignRightBtn.classList.toggle('active', hAlign === 'right');
    valignTopBtn.classList.toggle('active', vAlign === 'top');
    valignMiddleBtn.classList.toggle('active', vAlign === 'middle');
    valignBottomBtn.classList.toggle('active', vAlign === 'bottom');
  } else {
    boldBtn.classList.remove('active');
    italicBtn.classList.remove('active');
    flipXBtn.classList.remove('active');
    flipYBtn.classList.remove('active');
    for (const b of [alignLeftBtn, alignCenterBtn, alignRightBtn, valignTopBtn, valignMiddleBtn, valignBottomBtn]) {
      b.classList.remove('active');
    }
  }

  const rot = single ? normalizeRotation(single.rotation) : 0;
  rotateResetBtn.hidden = !(single && single.type !== 'connector' && rot !== 0);
  rotateResetBtn.textContent = `${rot}°`;

  const canMoveUp = computeLayerUpdates('forward').length > 0;
  const canMoveDown = computeLayerUpdates('backward').length > 0;
  bringFrontBtn.disabled = !canMoveUp;
  bringForwardBtn.disabled = !canMoveUp;
  sendBackwardBtn.disabled = !canMoveDown;
  sendBackBtn.disabled = !canMoveDown;
  updateLayersUI();
  if (typeof emitPresenceSelection === 'function') emitPresenceSelection();
  if (typeof aiFacilitatorCtrl !== 'undefined' && aiFacilitatorCtrl) aiFacilitatorCtrl.updateSelectionSummary();
}

function updateBoardBgUI() {
  const hex = normalizeHex(boardBgColor, '#F8FAFC');
  bgSwatchPreview.style.background = hex;
  bgColorPicker.value = hex;
  viewportEl.style.backgroundColor = hex;
  for (const dot of bgPalette.querySelectorAll('.bg-dot')) {
    dot.classList.toggle('active', dot.dataset.color === hex);
  }
}

function buildColorPalette() {
  colorPalette.innerHTML = '';
  for (const color of FILL_COLORS) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'color-dot';
    dot.dataset.color = color.toUpperCase();
    dot.style.background = color;
    dot.title = `Set fill / background ${color}`;
    dot.addEventListener('click', () => applyColorToSelection(color));
    colorPalette.appendChild(dot);
  }

  textColorPalette.innerHTML = '';
  for (const color of TEXT_COLORS) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'color-dot';
    dot.dataset.color = color.toUpperCase();
    dot.style.background = color;
    dot.title = `Set text color ${color}`;
    dot.addEventListener('click', () => applyTextColorToSelection(color));
    textColorPalette.appendChild(dot);
  }

  bgPalette.innerHTML = '';
  for (const color of BOARD_BG_COLORS) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'bg-dot';
    dot.dataset.color = color.toUpperCase();
    dot.style.background = color;
    dot.title = `Board background ${color}`;
    dot.addEventListener('click', () => applyBoardBgColor(color));
    bgPalette.appendChild(dot);
  }
  updateBoardBgUI();
}

// ==========================================
// CANVAS 2D DRAWING (HiDPI + Viewport Culling)
// ==========================================

for (const btn of toolRail.querySelectorAll('.rail-btn')) {
  btn.addEventListener('click', () => setTool(btn.dataset.tool));
}

fillColorPicker.addEventListener('change', (e) => applyColorToSelection(e.target.value));
clearTextBgBtn.addEventListener('click', clearTextBgSelection);
textColorPicker.addEventListener('change', (e) => applyTextColorToSelection(e.target.value));
fontFamilySelect.addEventListener('change', (e) => applyFontToSelection(e.target.value));
fontDecBtn.addEventListener('click', () => stepFontSizeSelection(-2));
fontSizeSelect.addEventListener('change', (e) => applyFontSizeToSelection(e.target.value));
fontIncBtn.addEventListener('click', () => stepFontSizeSelection(2));

boldBtn.addEventListener('click', toggleBoldSelection);
italicBtn.addEventListener('click', toggleItalicSelection);
alignLeftBtn.addEventListener('click', () => applyTextAlignSelection('left'));
alignCenterBtn.addEventListener('click', () => applyTextAlignSelection('center'));
alignRightBtn.addEventListener('click', () => applyTextAlignSelection('right'));
valignTopBtn.addEventListener('click', () => applyTextVAlignSelection('top'));
valignMiddleBtn.addEventListener('click', () => applyTextVAlignSelection('middle'));
valignBottomBtn.addEventListener('click', () => applyTextVAlignSelection('bottom'));
rotateStepBtn.addEventListener('click', () => rotateSelectionBy(45));
rotateResetBtn.addEventListener('click', () => resetSelectionRotation());
flipXBtn.addEventListener('click', () => flipSelection('x'));
flipYBtn.addEventListener('click', () => flipSelection('y'));
bringFrontBtn.addEventListener('click', () => arrangeSelection('front'));
bringForwardBtn.addEventListener('click', () => arrangeSelection('forward'));
sendBackwardBtn.addEventListener('click', () => arrangeSelection('backward'));
sendBackBtn.addEventListener('click', () => arrangeSelection('back'));

const boardMenuWrap = document.getElementById('boardMenuWrap');
const boardMenuBtn = document.getElementById('boardMenuBtn');
const boardMenuPopover = document.getElementById('boardMenuPopover');
const exportControlWrap = document.getElementById('exportControlWrap');
const exportMenuBtn = document.getElementById('exportMenuBtn');
const exportSubmenu = document.getElementById('exportSubmenu');
const exportPngBtn = document.getElementById('exportPngBtn');
const exportSvgBtn = document.getElementById('exportSvgBtn');
const exportPdfBtn = document.getElementById('exportPdfBtn');

function closeBoardMenu() {
  if (!boardMenuPopover || boardMenuPopover.hidden) return;
  boardMenuPopover.hidden = true;
  if (boardMenuBtn) boardMenuBtn.setAttribute('aria-expanded', 'false');
  if (bgPopover) bgPopover.hidden = true;
  if (bgMenuBtn) bgMenuBtn.setAttribute('aria-expanded', 'false');
  if (exportSubmenu) exportSubmenu.hidden = true;
  if (exportMenuBtn) exportMenuBtn.setAttribute('aria-expanded', 'false');
}

if (boardMenuBtn && boardMenuPopover) {
  boardMenuBtn.addEventListener('click', () => {
    const nextOpen = boardMenuPopover.hidden;
    boardMenuPopover.hidden = !nextOpen;
    boardMenuBtn.setAttribute('aria-expanded', String(nextOpen));
    if (!nextOpen) {
      if (bgPopover) bgPopover.hidden = true;
      if (bgMenuBtn) bgMenuBtn.setAttribute('aria-expanded', 'false');
      if (exportSubmenu) exportSubmenu.hidden = true;
      if (exportMenuBtn) exportMenuBtn.setAttribute('aria-expanded', 'false');
    }
  });
}

if (exportMenuBtn && exportSubmenu) {
  exportMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const nextOpen = exportSubmenu.hidden;
    exportSubmenu.hidden = !nextOpen;
    exportMenuBtn.setAttribute('aria-expanded', String(nextOpen));
    if (nextOpen && bgPopover) {
      bgPopover.hidden = true;
      if (bgMenuBtn) bgMenuBtn.setAttribute('aria-expanded', 'false');
    }
  });
}
if (exportPngBtn) {
  exportPngBtn.addEventListener('click', () => {
    closeBoardMenu();
    if (typeof exportBoardAsPng === 'function') exportBoardAsPng();
  });
}
if (exportSvgBtn) {
  exportSvgBtn.addEventListener('click', () => {
    closeBoardMenu();
    if (typeof exportBoardAsSvg === 'function') exportBoardAsSvg();
  });
}
if (exportPdfBtn) {
  exportPdfBtn.addEventListener('click', () => {
    closeBoardMenu();
    if (typeof exportBoardAsPdf === 'function') exportBoardAsPdf();
  });
}

bgMenuBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  const nextOpen = bgPopover.hidden;
  bgPopover.hidden = !nextOpen;
  bgMenuBtn.setAttribute('aria-expanded', String(nextOpen));
  if (nextOpen && exportSubmenu) {
    exportSubmenu.hidden = true;
    if (exportMenuBtn) exportMenuBtn.setAttribute('aria-expanded', 'false');
  }
});
bgColorPicker.addEventListener('change', (e) => applyBoardBgColor(e.target.value));
layersBtn.addEventListener('click', () => {
  closeBoardMenu();
  layersPanel.hidden = !layersPanel.hidden;
  if (!layersPanel.hidden) {
    updateLayersUI();
  } else {
    hoveredLayerId = null;
    scheduleRender();
  }
});
layersCloseBtn.addEventListener('click', () => {
  layersPanel.hidden = true;
  hoveredLayerId = null;
  scheduleRender();
});
stackPopoverCloseBtn.addEventListener('click', closeStackPopover);
document.addEventListener('click', (e) => {
  if (boardMenuPopover && !boardMenuPopover.hidden && boardMenuWrap && !boardMenuWrap.contains(e.target)) {
    closeBoardMenu();
  } else if (!bgPopover.hidden && !bgControlWrap.contains(e.target)) {
    bgPopover.hidden = true;
    bgMenuBtn.setAttribute('aria-expanded', 'false');
  }
  if (stackPopover && !stackPopover.hidden && !stackPopover.contains(e.target) && e.target !== canvas) {
    closeStackPopover();
  }
});

editSelectedBtn.addEventListener('mousedown', (e) => {
  // Keep inlineEditor focused until click runs so clicking "Done" closes instead of blur+reopening
  if (editingId) e.preventDefault();
});

if (commentSelectedBtn) {
  commentSelectedBtn.addEventListener('click', () => {
    if (selectedIds.size !== 1 || !commentsCtrl) return;
    const targetObj = findObj([...selectedIds][0]);
    if (!targetObj) return;
    commentsCtrl.open({
      target: {
        objectId: targetObj.id,
        label: `Pinned to ${TYPE_LABELS[targetObj.type] || targetObj.type}`,
      },
      filter: 'object',
      focusComposer: canComment,
    });
  });
}

editSelectedBtn.addEventListener('click', () => {
  if (selectedIds.size !== 1) return;
  const targetId = [...selectedIds][0];
  if (editingId === targetId) {
    closeInlineEditor(true);
    return;
  }
  openInlineEditor(findObj(targetId));
});

deleteSelectedBtn.addEventListener('click', () => deleteSelected({ skipConfirm: false }));

if (closeSelectionBtn) {
  closeSelectionBtn.addEventListener('mousedown', (e) => {
    if (editingId) e.preventDefault();
  });
  closeSelectionBtn.addEventListener('click', () => {
    if (editingId) closeInlineEditor(true);
    closeStackPopover();
    selectedIds.clear();
    updateSelectionUI();
    scheduleRender();
  });
}

document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;

  if (e.code === 'Space') {
    e.preventDefault();
    spaceHeld = true;
    updateCursor();
    return;
  }

  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    selectedIds = new Set(objects.map((o) => o.id));
    updateSelectionUI();
    scheduleRender();
    return;
  }
  if (mod && e.key === '0') { e.preventDefault(); zoomAt(1); return; }
  if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomAt(zoom * 1.2); return; }
  if (mod && e.key === '-') { e.preventDefault(); zoomAt(zoom / 1.2); return; }
  if (mod && canEdit && e.code === 'BracketRight') {
    e.preventDefault();
    arrangeSelection(e.shiftKey ? 'front' : 'forward');
    return;
  }
  if (mod && canEdit && e.code === 'BracketLeft') {
    e.preventDefault();
    arrangeSelection(e.shiftKey ? 'back' : 'backward');
    return;
  }
  if (mod) return;

  const key = e.key.toLowerCase();
  if (key === 'v') setTool('select');
  else if (key === 'h') setTool('hand');
  else if (canEdit && key === 's') setTool('sticky');
  else if (canEdit && key === 'r') setTool('rect');
  else if (canEdit && key === 'o') setTool('ellipse');
  else if (canEdit && key === 'd') setTool('halfcircle');
  else if (canEdit && key === 't') setTool('text');
  else if (canEdit && key === 'l') setTool('connector');
  else if (canEdit && key === 'f') setTool('frame');
  else if (key === 'escape') {
    closeBoardMenu();
    closeStackPopover();
    setTool('select');
    selectedIds.clear();
    updateSelectionUI();
    scheduleRender();
  } else if (canEdit && (key === 'delete' || key === 'backspace')) {
    e.preventDefault();
    deleteSelected({ skipConfirm: true });
  } else if (canEdit && key === 'enter' && selectedIds.size === 1) {
    e.preventDefault();
    openInlineEditor(findObj([...selectedIds][0]));
  }
});

document.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    spaceHeld = false;
    updateCursor();
  }
});

undoBtn.addEventListener('click', () => history.undo().catch((err) => showToast(err.message)));
redoBtn.addEventListener('click', () => history.redo().catch((err) => showToast(err.message)));

activityBtn.addEventListener('click', () => {
  closeBoardMenu();
  openActivityModal({ boardId, boardName: currentBoardName, onToast: showToast });
});

if (historyBtn) {
  historyBtn.addEventListener('click', () => {
    closeBoardMenu();
    openHistoryModal({
      boardId,
      boardName: currentBoardName,
      canEdit,
      canCompact: isOwner,
      onToast: showToast,
      onRestored: (res) => {
        if (res?.boardName) {
          currentBoardName = res.boardName;
          boardTitleInput.value = res.boardName;
          document.title = `${res.boardName} — Mirro`;
        }
        if (res?.bgColor) {
          boardBgColor = normalizeHex(res.bgColor, '#F8FAFC');
          updateBoardBgUI();
        }
        // If WS isn't connected, pull the restored snapshot & comments directly via REST
        if (typeof realtimeSync === 'undefined' || !realtimeSync.isActive()) {
          refreshBoard().catch(() => {});
          if (commentsCtrl) commentsCtrl.load();
        }
      },
    });
  });
}

let commentsCtrl = null;
let notifCenter = null;
let aiFacilitatorCtrl = null;

function getCommentPinSummary() {
  return commentsCtrl ? commentsCtrl.getOpenPinSummary() : { byObject: new Map(), canvasPins: [] };
}

function handleBoardCommentEvent(msg) {
  if (commentsCtrl) commentsCtrl.handleWsEvent(msg);
}

function handleBoardAiEvent(msg) {
  if (aiFacilitatorCtrl) aiFacilitatorCtrl.handleWsEvent(msg);
}

function handleBoardNotificationEvent(msg) {
  if (msg?.type === 'notification:new' && msg.notification && notifCenter) {
    notifCenter.pushLive(msg.notification);
  }
}

function openCommentFromCanvas(info) {
  if (!commentsCtrl) return;
  if (info.objectId) {
    const obj = typeof findObj === 'function' ? findObj(info.objectId) : null;
    const label = info.label || (obj ? `Pinned to ${TYPE_LABELS[obj.type] || obj.type}` : 'Object');
    commentsCtrl.open({
      target: {
        objectId: info.objectId,
        label,
      },
      commentId: info.commentId || null,
      filter: 'object',
      focusComposer: Boolean(info.focusComposer),
    });
    return;
  }
  if (info.commentId && !info.focusComposer) {
    commentsCtrl.open({ commentId: info.commentId });
    return;
  }
  commentsCtrl.open({
    target: {
      objectId: null,
      anchorX: info.anchorX ?? null,
      anchorY: info.anchorY ?? null,
      label: info.label || null,
    },
    filter: 'open',
    focusComposer: Boolean(info.focusComposer),
  });
}

if (aiBtn) {
  aiBtn.addEventListener('click', () => {
    closeBoardMenu();
    if (aiFacilitatorCtrl) aiFacilitatorCtrl.open();
  });
}

if (commentsBtn) {
  commentsBtn.addEventListener('click', () => {
    closeBoardMenu();
    if (commentsCtrl) commentsCtrl.open({ target: null });
  });
}

shareBtn.addEventListener('click', () => {
  closeBoardMenu();
  openShareModal({ boardId, boardName: currentBoardName, onToast: showToast });
});

logoutBtn.addEventListener('click', async () => {
  closeBoardMenu();
  if (typeof resetBoardPresence === 'function') resetBoardPresence();
  if (typeof realtimeSync !== 'undefined') realtimeSync.destroy();
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // clear local session even if server unreachable
  }
  clearToken();
  window.location.href = '/login';
});

window.addEventListener('beforeunload', () => {
  if (typeof resetBoardPresence === 'function') resetBoardPresence();
  if (typeof realtimeSync !== 'undefined') realtimeSync.destroy();
});

// Access Denied UI (never exposes board title or contents)
function showAccessDenied() {
  document.title = 'Access Denied — Mirro';
  boardTitleInput.value = 'Board unavailable';
  boardTitleInput.readOnly = true;
  roleBadgeEl.textContent = '';
  if (syncStatusBadge) syncStatusBadge.hidden = true;
  if (presenceStack) presenceStack.hidden = true;
  if (typeof resetBoardPresence === 'function') resetBoardPresence();
  closeBoardMenu();
  bgControlWrap.hidden = true;
  bgPopover.hidden = true;
  if (exportControlWrap) exportControlWrap.hidden = true;
  layersBtn.style.display = 'none';
  layersPanel.hidden = true;
  undoBtn.style.display = 'none';
  redoBtn.style.display = 'none';
  activityBtn.style.display = 'none';
  if (historyBtn) historyBtn.style.display = 'none';
  if (aiBtn) aiBtn.style.display = 'none';
  if (commentsBtn) commentsBtn.style.display = 'none';
  if (notifBtn) notifBtn.style.display = 'none';
  shareBtn.style.display = 'none';
  toolRail.style.display = 'none';
  selectionBar.hidden = true;
  canvasHint.textContent = '';
  canvas.style.display = 'none';
  const zoomBar = document.querySelector('.zoom-controls');
  if (zoomBar) zoomBar.style.display = 'none';
  const deniedEl = document.getElementById('accessDenied');
  if (deniedEl) deniedEl.hidden = false;
  document.body.classList.remove('auth-pending');
}

function applyBoardRoleUI(nextRole, { announce = false, sharedByName = null, sharedByEmail = null } = {}) {
  const prevCanEdit = canEdit;
  const role = String(nextRole || 'viewer');
  isOwner = role === 'owner';
  canEdit = role === 'owner' || role === 'editor';
  canComment = role === 'owner' || role === 'editor' || role === 'commenter';
  if (commentsCtrl) commentsCtrl.setRole(role);
  if (aiFacilitatorCtrl) aiFacilitatorCtrl.setRole(role);

  roleBadgeEl.textContent = role;
  if (sharedByName !== null) {
    if (role !== 'owner' && sharedByName) {
      const emailPart = sharedByEmail ? ` (${sharedByEmail})` : '';
      roleBadgeEl.title = `Shared by ${sharedByName}${emailPart}`;
    } else {
      roleBadgeEl.title = '';
    }
  }

  boardTitleInput.readOnly = !isOwner;
  boardTitleInput.title = isOwner ? 'Click to rename board' : 'Only the owner can rename this board';

  bgControlWrap.hidden = !canEdit;
  if (!canEdit && bgPopover) bgPopover.hidden = true;
  undoBtn.style.display = canEdit ? '' : 'none';
  redoBtn.style.display = canEdit ? '' : 'none';
  for (const el of toolRail.querySelectorAll('.edit-only')) {
    el.style.display = canEdit ? '' : 'none';
  }

  if (!canEdit) {
    if (typeof closeInlineEditor === 'function' && editingId) closeInlineEditor(false);
    selectedIds.clear();
    setTool('hand');
  } else if (!prevCanEdit && activeTool === 'hand') {
    setTool('select');
  } else {
    canvasHint.textContent = canEdit
      ? (TOOL_HINTS[activeTool] || '')
      : (canComment ? 'Commenter · Click any object to comment or reply · Drag to pan' : 'Read-only · Drag to pan · Ctrl+Wheel to zoom');
  }

  if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
    const snap = typeof realtimeSync.getUndoState === 'function' ? realtimeSync.getUndoState() : null;
    if (snap) {
      undoBtn.disabled = !canEdit || !snap.canUndo;
      redoBtn.disabled = !canEdit || !snap.canRedo;
    } else if (!canEdit) {
      undoBtn.disabled = true;
      redoBtn.disabled = true;
    }
  } else {
    history.notify();
  }

  updateSelectionUI();
  scheduleRender();

  if (announce) {
    const label = role.charAt(0).toUpperCase() + role.slice(1);
    showToast(`Your access was updated to ${label}.`);
  }
}

function handleBoardAccessChange(msg) {
  if (!msg || typeof msg.type !== 'string') return;
  if (msg.type === 'access:revoked') {
    if (typeof closeInlineEditor === 'function' && editingId) closeInlineEditor(false);
    selectedIds.clear();
    if (typeof realtimeSync !== 'undefined') realtimeSync.destroy();
    showAccessDenied();
    showToast(msg.reason || 'Your access to this board was removed.');
    return;
  }
  if (msg.type === 'access:updated' && msg.role) {
    applyBoardRoleUI(msg.role, { announce: true });
  }
}

window.addEventListener('resize', resizeCanvas);

async function init() {
  if (!getToken()) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    return;
  }
  try {
    const me = await api('/api/auth/me');
    const board = (me.boards || []).find((b) => String(b.id) === String(boardId));
    if (!board) {
      showAccessDenied();
      return;
    }

    currentBoardName = board.name;
    boardBgColor = normalizeHex(board.bgColor, '#F8FAFC');
    boardTitleInput.value = board.name;
    document.title = `${board.name} — Mirro`;
    applyBoardRoleUI(board.role, {
      sharedByName: board.sharedByName || '',
      sharedByEmail: board.sharedByEmail || '',
    });

    buildColorPalette();
    setTool(canEdit ? 'select' : 'hand');
    document.body.classList.remove('auth-pending');
    resizeCanvas();
    history.notify();

    await refreshBoard();
    fitToContent();
    startRealtimeBoard(board);

    if (typeof createCommentsController === 'function') {
      commentsCtrl = createCommentsController({
        boardId,
        countBadgeEl: commentsCountBadge,
        onCommentsChanged: () => scheduleRender(),
        onJumpToAnchor: (c) => {
          const rect = canvas.getBoundingClientRect();
          const drawerOpen = Boolean(document.querySelector('.comments-drawer'));
          const drawerOffset = drawerOpen && rect.width > 760 ? 390 : 0;
          const visibleCenterX = (rect.width - drawerOffset) / 2;
          const visibleCenterY = rect.height / 2;
          if (c.objectId) {
            const obj = findObj(c.objectId);
            if (obj) {
              const b = getBounds(obj);
              panX = visibleCenterX - ((b.minX + b.maxX) / 2) * zoom;
              panY = visibleCenterY - ((b.minY + b.maxY) / 2) * zoom;
              commentFocusObjectId = obj.id;
              commentFocusPin = null;
              if (canEdit) selectedIds = new Set([obj.id]);
              updateSelectionUI();
              scheduleRender();
              return;
            }
          }
          if (c.anchorX !== null && c.anchorY !== null) {
            panX = visibleCenterX - Number(c.anchorX) * zoom;
            panY = visibleCenterY - Number(c.anchorY) * zoom;
            commentFocusObjectId = null;
            commentFocusPin = { x: Number(c.anchorX), y: Number(c.anchorY) };
            scheduleRender();
          }
        },
        onHoverAnchor: (c) => {
          if (!c) {
            commentHoverObjectId = null;
            commentHoverPin = null;
          } else if (c.objectId) {
            commentHoverObjectId = c.objectId;
            commentHoverPin = null;
          } else if (c.anchorX !== null && c.anchorY !== null) {
            commentHoverObjectId = null;
            commentHoverPin = { x: Number(c.anchorX), y: Number(c.anchorY) };
          } else {
            commentHoverObjectId = null;
            commentHoverPin = null;
          }
          scheduleRender();
        },
        onClose: () => {
          commentFocusObjectId = null;
          commentFocusPin = null;
          commentHoverObjectId = null;
          commentHoverPin = null;
          scheduleRender();
        },
        hasObject: (id) => Boolean(findObj(id)),
        onToast: showToast,
      });
      commentsCtrl.setRole(board.role, me.user?.id || '');
      commentsCtrl.load();
    }

    if (typeof createNotificationCenter === 'function' && notifBtn) {
      notifCenter = createNotificationCenter({
        buttonEl: notifBtn,
        badgeEl: notifBadge,
        popoverEl: notifPopover,
        onNavigate: (item) => {
          if (item.boardId && String(item.boardId) === String(boardId) && item.commentId && commentsCtrl) {
            commentsCtrl.open({ commentId: item.commentId });
          } else if (item.boardId) {
            const suffix = item.commentId ? `?comment=${encodeURIComponent(item.commentId)}` : '';
            window.location.href = `/board/${encodeURIComponent(item.boardId)}${suffix}`;
          }
        },
        onToast: showToast,
      });
      notifCenter.refresh();
    }

    if (typeof createAiFacilitatorController === 'function') {
      aiFacilitatorCtrl = createAiFacilitatorController({
        boardId,
        activityDotEl: aiActiveDot,
        getSelectedStickyIds: () => objects.filter((o) => selectedIds.has(o.id) && o.type === 'sticky').map((o) => o.id),
        onApplied: (job) => {
          const createdIds = job?.applyMeta?.createdIds;
          if (Array.isArray(createdIds) && createdIds.length > 0 && canEdit) {
            selectedIds = new Set(createdIds.filter((id) => Boolean(findObj(id))));
            updateSelectionUI();
            fitToContent();
          }
          scheduleRender();
        },
        onUndoStateChanged: () => {
          if (typeof realtimeSync !== 'undefined' && realtimeSync.isActive()) {
            const snap = realtimeSync.getUndoState();
            const aiUndo = aiFacilitatorCtrl ? aiFacilitatorCtrl.hasAnyUndoableAiJob() : false;
            const aiRedo = aiFacilitatorCtrl ? aiFacilitatorCtrl.hasAnyRedoableAiJob() : false;
            undoBtn.disabled = !canEdit || (!snap.canUndo && !aiUndo);
            redoBtn.disabled = !canEdit || (!snap.canRedo && !aiRedo);
          }
        },
        onToast: showToast,
      });
      aiFacilitatorCtrl.setRole(board.role, me.user?.id || '');
      aiFacilitatorCtrl.loadJobs();
    }

    const params = new URLSearchParams(window.location.search);
    const jumpCommentId = params.get('comment');
    if (jumpCommentId && commentsCtrl) {
      window.history.replaceState({}, '', window.location.pathname);
      commentsCtrl.open({ commentId: jumpCommentId });
    }
    if (isOwner && params.get('new') === '1') {
      window.history.replaceState({}, '', window.location.pathname);
      boardTitleInput.focus();
      boardTitleInput.select();
    }
  } catch (err) {
    if (err.status === 401) {
      clearToken();
      window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
      return;
    }
    if (err.status === 403 || err.status === 404) {
      showAccessDenied();
      return;
    }
    document.body.classList.remove('auth-pending');
    showToast(err.message || 'Could not load board');
  }
}

init();

