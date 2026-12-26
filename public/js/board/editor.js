// Mirro board module: inline floating text editor overlay
function positionInlineEditor() {
  const obj = findObj(editingId);
  if (!obj) return;
  const s = worldToScreen(obj.x, obj.y);
  const isFrame = obj.type === 'frame';
  const w = isFrame ? Math.max(160, Math.min(360, obj.w * zoom)) : Math.max(120, obj.w * zoom);
  const h = isFrame ? 34 : Math.max(40, obj.h * zoom);
  const rot = obj.type === 'connector' ? 0 : normalizeRotation(obj.rotation);
  const tColor = getEffectiveTextColor(obj);
  const fSize = getEffectiveFontSize(obj);

  inlineEditor.style.left = `${s.x}px`;
  inlineEditor.style.top = `${isFrame ? s.y - 38 : s.y}px`;
  inlineEditor.style.width = `${w}px`;
  inlineEditor.style.height = `${h}px`;
  inlineEditor.style.fontFamily = getFontStack(obj.fontFamily || 'sans');
  inlineEditor.style.fontSize = `${Math.max(12, Math.round(fSize * zoom))}px`;
  inlineEditor.style.fontWeight = obj.isBold ? '700' : '400';
  inlineEditor.style.fontStyle = obj.isItalic ? 'italic' : 'normal';
  inlineEditor.style.textAlign = isFrame ? 'left' : getEffectiveTextAlign(obj);
  inlineEditor.style.color = tColor;
  // Keep light text legible while editing
  const lightText = !isDarkColor(tColor);
  inlineEditor.style.background = obj.type === 'text' && obj.bgColor
    ? obj.bgColor
    : (lightText ? 'rgba(15, 23, 42, 0.9)' : 'rgba(255, 255, 255, 0.96)');
  inlineEditor.style.transform = rot && !isFrame ? `rotate(${rot}deg)` : 'none';
}

function openInlineEditor(obj) {
  if (!canEdit || !obj || obj.type === 'connector') return;
  if (editingId && editingId !== obj.id) {
    closeInlineEditor(true);
  }
  editingId = obj.id;
  inlineEditor.value = obj.text || '';
  inlineEditor.dataset.original = obj.text || '';
  inlineEditor.hidden = false;
  positionInlineEditor();
  inlineEditor.focus();
  inlineEditor.select();
  if (typeof updateSelectionUI === 'function') updateSelectionUI();
  if (typeof emitPresenceSelection === 'function') emitPresenceSelection();
  scheduleRender();
}

async function closeInlineEditor(save = true) {
  if (!editingId) return;
  const id = editingId;
  const obj = findObj(id);
  const before = inlineEditor.dataset.original ?? '';
  let after = inlineEditor.value;
  if (obj && obj.type === 'frame') {
    after = after.replace(/\s+/g, ' ').trim() || 'Frame';
  }
  editingId = null;
  inlineEditor.hidden = true;
  if (typeof updateSelectionUI === 'function') updateSelectionUI();
  if (typeof emitPresenceSelection === 'function') emitPresenceSelection();
  scheduleRender();

  if (!save || !obj || before === after) return;
  obj.text = after;
  updateLayersUI();
  scheduleRender();

  try {
    await patchObjectApi(id, { text: after });
    history.push({
      undo: async () => {
        await patchObjectApi(id, { text: before });
        const cur = findObj(id);
        if (cur) cur.text = before;
        scheduleRender();
      },
      redo: async () => {
        await patchObjectApi(id, { text: after });
        const cur = findObj(id);
        if (cur) cur.text = after;
        scheduleRender();
      },
    });
  } catch (err) {
    obj.text = before;
    scheduleRender();
    showToast(err.message || 'Could not save text');
  }
}

inlineEditor.addEventListener('blur', () => closeInlineEditor(true));
inlineEditor.addEventListener('keydown', (e) => {
  const curObj = editingId ? findObj(editingId) : null;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeInlineEditor(false);
  } else if (e.key === 'Enter' && curObj && curObj.type === 'frame') {
    e.preventDefault();
    closeInlineEditor(true);
  } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    closeInlineEditor(true);
  }
});

// ==========================================
// POINTER INTERACTIONS
// ==========================================
