// Board canvas controller for /board/:boardId.
// Uses unified api.js, confirm.js, and undo.js directly.

const boardId = decodeURIComponent(window.location.pathname.split('/').filter(Boolean).pop() || '');

const STICKY_COLORS = ['#FEF08A', '#BBF7D0', '#BFDBFE', '#FBCFE8', '#FED7AA'];
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.5;
const MIN_NOTE_W = 140;
const MIN_NOTE_H = 110;

const canvas = document.getElementById('canvas');
const viewport = document.getElementById('viewport');
const boardTitleInput = document.getElementById('boardTitleInput');
const roleBadgeEl = document.getElementById('roleBadge');
const addStickyBtn = document.getElementById('addStickyBtn');
const undoBtn = document.getElementById('undoBtn');
const redoBtn = document.getElementById('redoBtn');
const activityBtn = document.getElementById('activityBtn');
const shareBtn = document.getElementById('shareBtn');
const logoutBtn = document.getElementById('logoutBtn');
const zoomOutBtn = document.getElementById('zoomOutBtn');
const zoomResetBtn = document.getElementById('zoomResetBtn');
const zoomInBtn = document.getElementById('zoomInBtn');
const zoomFitBtn = document.getElementById('zoomFitBtn');
const toastEl = document.getElementById('toast');

let canEdit = false;
let isOwner = false;
let savingTitle = false;
let currentBoardName = 'Board';
let objectsState = [];
let toastTimer = null;

function formatUntitledBoardName(date = new Date()) {
  const d = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const t = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `Untitled - ${d} ${t}`;
}

// Camera state for infinite drag-to-pan + zoom
let panX = 0;
let panY = 0;
let zoom = 1;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

// Apply camera transform to canvas and scale the dot grid to match
function applyCamera() {
  canvas.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  const gridSize = Math.max(8, 24 * zoom);
  viewport.style.backgroundSize = `${gridSize}px ${gridSize}px`;
  viewport.style.backgroundPosition = `${panX}px ${panY}px`;
  zoomResetBtn.textContent = `${Math.round(zoom * 100)}%`;
}

// Zoom smoothly while keeping screen point (cx, cy) anchored under cursor / center
function setZoomAt(nextZoom, cx, cy) {
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(nextZoom.toFixed(2))));
  if (clamped === zoom) return;
  const worldX = (cx - panX) / zoom;
  const worldY = (cy - panY) / zoom;
  zoom = clamped;
  panX = cx - worldX * zoom;
  panY = cy - worldY * zoom;
  applyCamera();
}

function zoomByFactor(factor) {
  const rect = viewport.getBoundingClientRect();
  setZoomAt(zoom * factor, rect.width / 2, rect.height / 2);
}

function resetZoom() {
  const rect = viewport.getBoundingClientRect();
  setZoomAt(1, rect.width / 2, rect.height / 2);
}

function fitToContent() {
  if (objectsState.length === 0) {
    panX = 0;
    panY = 0;
    zoom = 1;
    applyCamera();
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const obj of objectsState) {
    const x = Number(obj.x || 0);
    const y = Number(obj.y || 0);
    const w = Math.max(MIN_NOTE_W, Number(obj.w || 220));
    const h = Math.max(MIN_NOTE_H, Number(obj.h || 180));
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  }
  const rect = viewport.getBoundingClientRect();
  const pad = 80;
  const contentW = Math.max(100, maxX - minX);
  const contentH = Math.max(100, maxY - minY);
  const fitZoom = Math.min(
    1.25,
    Math.max(MIN_ZOOM, Math.min((rect.width - pad * 2) / contentW, (rect.height - pad * 2) / contentH)),
  );
  zoom = Number(fitZoom.toFixed(2));
  panX = (rect.width - contentW * zoom) / 2 - minX * zoom;
  panY = (rect.height - contentH * zoom) / 2 - minY * zoom;
  applyCamera();
}

zoomOutBtn.addEventListener('click', () => zoomByFactor(0.8));
zoomInBtn.addEventListener('click', () => zoomByFactor(1.25));
zoomResetBtn.addEventListener('click', resetZoom);
zoomFitBtn.addEventListener('click', fitToContent);

// Click-and-drag on empty canvas (or middle-mouse anywhere) to pan in all directions
viewport.addEventListener('pointerdown', (e) => {
  const isMiddle = e.button === 1;
  const isEmptyLeft = e.button === 0 && !e.target.closest('.sticky') && !e.target.closest('.zoom-controls');
  if (!isMiddle && !isEmptyLeft) return;

  e.preventDefault();
  viewport.classList.add('panning');
  const startX = e.clientX;
  const startY = e.clientY;
  const startPanX = panX;
  const startPanY = panY;

  const onMove = (ev) => {
    panX = startPanX + (ev.clientX - startX);
    panY = startPanY + (ev.clientY - startY);
    applyCamera();
  };

  const onUp = () => {
    viewport.classList.remove('panning');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
});

// Mouse wheel: Ctrl/Cmd+Wheel zooms at cursor; plain wheel pans smoothly
viewport.addEventListener(
  'wheel',
  (e) => {
    // Allow scrolling long text inside a sticky note textarea
    if (e.target.closest('textarea') && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const rect = viewport.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setZoomAt(zoom * factor, e.clientX - rect.left, e.clientY - rect.top);
    } else {
      panX -= e.deltaX;
      panY -= e.deltaY;
      applyCamera();
    }
  },
  { passive: false },
);

// Keyboard zoom shortcuts: Ctrl+= (zoom in), Ctrl+- (zoom out), Ctrl+0 (reset)
document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  if (e.key === '=' || e.key === '+') {
    e.preventDefault();
    zoomByFactor(1.25);
  } else if (e.key === '-') {
    e.preventDefault();
    zoomByFactor(0.8);
  } else if (e.key === '0') {
    e.preventDefault();
    resetZoom();
  }
});

applyCamera();

const history = createUndoManager({
  maxSteps: 50,
  onChange: ({ canUndo, canRedo }) => {
    undoBtn.disabled = !canEdit || !canUndo;
    redoBtn.disabled = !canEdit || !canRedo;
  },
});

history.bindShortcuts((err) => showToast(err.message || 'Undo/Redo failed'));

undoBtn.addEventListener('click', () => {
  if (!canEdit) return;
  history.undo().catch((err) => showToast(err.message || 'Undo failed'));
});

redoBtn.addEventListener('click', () => {
  if (!canEdit) return;
  history.redo().catch((err) => showToast(err.message || 'Redo failed'));
});

async function refreshBoard() {
  const data = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`);
  objectsState = data.objects || [];
  renderObjects(objectsState);
}

function renderObjects(objects) {
  canvas.innerHTML = '';
  for (const obj of objects) {
    canvas.appendChild(createStickyElement(obj));
  }
}

function createStickyElement(obj) {
  const el = document.createElement('div');
  el.className = 'sticky';
  el.dataset.id = obj.id;
  el.style.left = `${Number(obj.x || 0)}px`;
  el.style.top = `${Number(obj.y || 0)}px`;
  el.style.width = `${Math.max(MIN_NOTE_W, Number(obj.w || 220))}px`;
  el.style.height = `${Math.max(MIN_NOTE_H, Number(obj.h || 180))}px`;
  el.style.backgroundColor = obj.color || STICKY_COLORS[0];

  const header = document.createElement('div');
  header.className = 'sticky-header';

  const colorsWrap = document.createElement('div');
  colorsWrap.className = 'sticky-colors';

  if (canEdit) {
    for (const hex of STICKY_COLORS) {
      const dot = document.createElement('button');
      dot.type = 'button';
      const isActive = (obj.color || STICKY_COLORS[0]).toLowerCase() === hex.toLowerCase();
      dot.className = `color-dot${isActive ? ' active' : ''}`;
      dot.style.backgroundColor = hex;
      dot.title = 'Change color';
      dot.addEventListener('pointerdown', (e) => e.stopPropagation());
      dot.addEventListener('click', async (e) => {
        e.stopPropagation();
        const oldColor = obj.color || STICKY_COLORS[0];
        if (oldColor.toLowerCase() === hex.toLowerCase()) return;
        const id = obj.id;
        try {
          await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ color: hex }),
          });
          obj.color = hex;
          el.style.backgroundColor = hex;
          colorsWrap.querySelectorAll('.color-dot').forEach((d) => d.classList.remove('active'));
          dot.classList.add('active');

          history.push({
            undo: async () => {
              await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ color: oldColor }),
              });
              await refreshBoard();
            },
            redo: async () => {
              await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ color: hex }),
              });
              await refreshBoard();
            },
          });
        } catch (err) {
          showToast(err.message || 'Could not update color');
        }
      });
      colorsWrap.appendChild(dot);
    }
  }

  header.appendChild(colorsWrap);

  if (canEdit) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'sticky-delete';
    delBtn.textContent = '×';
    delBtn.title = 'Delete sticky note';
    delBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await confirmDialog({
        title: 'Delete sticky note?',
        message: 'You can still bring it back with Undo (Ctrl+Z).',
        confirmText: 'Delete Note',
      });
      if (!ok) return;

      const snapshot = {
        type: obj.type || 'sticky',
        x: Number(obj.x || 0),
        y: Number(obj.y || 0),
        w: Number(obj.w || 220),
        h: Number(obj.h || 180),
        text: obj.text || '',
        color: obj.color || STICKY_COLORS[0],
      };
      let currentId = obj.id;

      try {
        await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(currentId)}`, {
          method: 'DELETE',
        });
        await refreshBoard();
        history.push({
          undo: async () => {
            const res = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`, {
              method: 'POST',
              body: JSON.stringify(snapshot),
            });
            currentId = res.id;
            await refreshBoard();
          },
          redo: async () => {
            await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(currentId)}`, {
              method: 'DELETE',
            });
            await refreshBoard();
          },
        });
      } catch (err) {
        showToast(err.message || 'Could not delete note');
      }
    });
    header.appendChild(delBtn);
  }

  const textarea = document.createElement('textarea');
  textarea.className = 'sticky-text';
  textarea.placeholder = canEdit ? 'Write a note...' : '';
  textarea.value = obj.text || '';
  textarea.readOnly = !canEdit;

  let textBeforeFocus = obj.text || '';
  textarea.addEventListener('focus', () => {
    textBeforeFocus = textarea.value;
  });
  textarea.addEventListener('blur', async () => {
    if (!canEdit) return;
    const newText = textarea.value;
    const oldText = textBeforeFocus;
    if (newText === oldText) return;
    const id = obj.id;
    try {
      await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ text: newText }),
      });
      obj.text = newText;
      history.push({
        undo: async () => {
          await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ text: oldText }),
          });
          await refreshBoard();
        },
        redo: async () => {
          await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ text: newText }),
          });
          await refreshBoard();
        },
      });
    } catch (err) {
      showToast(err.message || 'Could not save text');
    }
  });

  if (canEdit) {
    header.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const oldX = Number(obj.x || 0);
      const oldY = Number(obj.y || 0);
      let newX = oldX;
      let newY = oldY;

      const onMove = (ev) => {
        newX = Math.round(oldX + (ev.clientX - startX) / zoom);
        newY = Math.round(oldY + (ev.clientY - startY) / zoom);
        el.style.left = `${newX}px`;
        el.style.top = `${newY}px`;
      };

      const onUp = async () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (newX === oldX && newY === oldY) return;
        const id = obj.id;
        try {
          await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ x: newX, y: newY }),
          });
          obj.x = newX;
          obj.y = newY;
          history.push({
            undo: async () => {
              await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ x: oldX, y: oldY }),
              });
              await refreshBoard();
            },
            redo: async () => {
              await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ x: newX, y: newY }),
              });
              await refreshBoard();
            },
          });
        } catch (err) {
          el.style.left = `${oldX}px`;
          el.style.top = `${oldY}px`;
          showToast(err.message || 'Could not move note');
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  el.append(header, textarea);

  if (canEdit) {
    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    handle.title = 'Drag to resize';
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const oldW = el.offsetWidth;
      const oldH = el.offsetHeight;
      let newW = oldW;
      let newH = oldH;

      const onMove = (ev) => {
        newW = Math.max(MIN_NOTE_W, Math.round(oldW + (ev.clientX - startX) / zoom));
        newH = Math.max(MIN_NOTE_H, Math.round(oldH + (ev.clientY - startY) / zoom));
        el.style.width = `${newW}px`;
        el.style.height = `${newH}px`;
      };

      const onUp = async () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (newW === oldW && newH === oldH) return;
        const id = obj.id;
        try {
          await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ w: newW, h: newH }),
          });
          obj.w = newW;
          obj.h = newH;
          history.push({
            undo: async () => {
              await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ w: oldW, h: oldH }),
              });
              await refreshBoard();
            },
            redo: async () => {
              await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ w: newW, h: newH }),
              });
              await refreshBoard();
            },
          });
        } catch (err) {
          el.style.width = `${oldW}px`;
          el.style.height = `${oldH}px`;
          showToast(err.message || 'Could not resize note');
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    el.appendChild(handle);
  }

  return el;
}

addStickyBtn.addEventListener('click', async () => {
  if (!canEdit) return;
  const rect = viewport.getBoundingClientRect();
  const payload = {
    type: 'sticky',
    x: Math.round((rect.width / 2 - panX) / zoom - 110),
    y: Math.round((rect.height / 2 - panY) / zoom - 90),
    w: 220,
    h: 180,
    text: '',
    color: STICKY_COLORS[0],
  };
  try {
    const res = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    let currentId = res.id;
    await refreshBoard();

    history.push({
      undo: async () => {
        await api(`/api/boards/${encodeURIComponent(boardId)}/objects/${encodeURIComponent(currentId)}`, {
          method: 'DELETE',
        });
        await refreshBoard();
      },
      redo: async () => {
        const restored = await api(`/api/boards/${encodeURIComponent(boardId)}/objects`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        currentId = restored.id;
        await refreshBoard();
      },
    });
  } catch (err) {
    showToast(err.message || 'Could not create sticky note');
  }
});

activityBtn.addEventListener('click', () => {
  openActivityModal({
    boardId,
    boardName: currentBoardName,
    onToast: showToast,
  });
});

shareBtn.addEventListener('click', () => {
  openShareModal({
    boardId,
    boardName: currentBoardName,
    onToast: showToast,
  });
});

logoutBtn.addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // Ignore logout errors if token already expired
  } finally {
    clearToken();
    window.location.href = '/login';
  }
});

async function saveBoardTitle() {
  if (!isOwner || savingTitle) return;
  const typed = boardTitleInput.value.trim();
  const nextName = typed
    || (currentBoardName.startsWith('Untitled') ? currentBoardName : formatUntitledBoardName());

  if (nextName === currentBoardName) {
    boardTitleInput.value = currentBoardName;
    return;
  }

  savingTitle = true;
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
  } finally {
    savingTitle = false;
  }
}

boardTitleInput.addEventListener('blur', () => {
  saveBoardTitle();
});

boardTitleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    boardTitleInput.blur();
  } else if (e.key === 'Escape') {
    boardTitleInput.value = currentBoardName;
    boardTitleInput.blur();
  }
});

function showAccessDenied() {
  document.title = 'Access Denied — Mirro';
  boardTitleInput.value = 'Board unavailable';
  boardTitleInput.readOnly = true;
  roleBadgeEl.textContent = '';
  addStickyBtn.style.display = 'none';
  undoBtn.style.display = 'none';
  redoBtn.style.display = 'none';
  activityBtn.style.display = 'none';
  shareBtn.style.display = 'none';
  canvasEl.style.display = 'none';
  const zoomBar = document.querySelector('.zoom-controls');
  if (zoomBar) zoomBar.style.display = 'none';
  const deniedEl = document.getElementById('accessDenied');
  if (deniedEl) deniedEl.hidden = false;
  document.body.classList.remove('auth-pending');
}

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
    boardTitleInput.value = board.name;
    document.title = `${board.name} — Mirro`;
    roleBadgeEl.textContent = board.role;
    if (board.role !== 'owner' && board.sharedByName) {
      const emailPart = board.sharedByEmail ? ` (${board.sharedByEmail})` : '';
      roleBadgeEl.title = `Shared by ${board.sharedByName}${emailPart}`;
    } else {
      roleBadgeEl.title = '';
    }
    isOwner = board.role === 'owner';
    boardTitleInput.readOnly = !isOwner;
    boardTitleInput.title = isOwner ? 'Click to rename board' : 'Only the owner can rename this board';
    document.body.classList.remove('auth-pending');
    canEdit = board.role === 'owner' || board.role === 'editor';
    addStickyBtn.style.display = canEdit ? '' : 'none';
    undoBtn.style.display = canEdit ? '' : 'none';
    redoBtn.style.display = canEdit ? '' : 'none';
    history.notify();

    await refreshBoard();
    fitToContent();

    const params = new URLSearchParams(window.location.search);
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
