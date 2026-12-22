// Board canvas controller for /board/:boardId.
// Uses unified api.js, confirm.js, and undo.js directly.

const boardId = decodeURIComponent(window.location.pathname.split('/').filter(Boolean).pop() || '');

const STICKY_COLORS = ['#FEF08A', '#BBF7D0', '#BFDBFE', '#FBCFE8', '#FED7AA'];
const MIN_BOARD_W = 2400;
const MIN_BOARD_H = 1600;
const MIN_NOTE_W = 140;
const MIN_NOTE_H = 110;

const canvas = document.getElementById('canvas');
const viewport = document.getElementById('viewport');
const boardTitleEl = document.getElementById('boardTitle');
const roleBadgeEl = document.getElementById('roleBadge');
const addStickyBtn = document.getElementById('addStickyBtn');
const undoBtn = document.getElementById('undoBtn');
const redoBtn = document.getElementById('redoBtn');
const logoutBtn = document.getElementById('logoutBtn');
const toastEl = document.getElementById('toast');

let canEdit = false;
let objectsState = [];
let toastTimer = null;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

// Auto-expand the board whenever notes are dragged or resized near the edges
function expandBoardIfNeeded() {
  let maxRight = MIN_BOARD_W;
  let maxBottom = MIN_BOARD_H;
  for (const obj of objectsState) {
    const right = Number(obj.x || 0) + Number(obj.w || 220) + 400;
    const bottom = Number(obj.y || 0) + Number(obj.h || 180) + 400;
    if (right > maxRight) maxRight = right;
    if (bottom > maxBottom) maxBottom = bottom;
  }
  canvas.style.width = `${maxRight}px`;
  canvas.style.height = `${maxBottom}px`;
}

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
  expandBoardIfNeeded();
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
        newX = Math.max(0, Math.round(oldX + (ev.clientX - startX)));
        newY = Math.max(0, Math.round(oldY + (ev.clientY - startY)));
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
          expandBoardIfNeeded();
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
        newW = Math.max(MIN_NOTE_W, Math.round(oldW + (ev.clientX - startX)));
        newH = Math.max(MIN_NOTE_H, Math.round(oldH + (ev.clientY - startY)));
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
          expandBoardIfNeeded();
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
  const payload = {
    type: 'sticky',
    x: Math.max(40, Math.round(viewport.scrollLeft + 120)),
    y: Math.max(40, Math.round(viewport.scrollTop + 100)),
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

async function init() {
  if (!getToken()) {
    window.location.href = '/login';
    return;
  }
  try {
    const me = await api('/api/auth/me');
    const board = (me.boards || []).find((b) => String(b.id) === String(boardId));
    if (!board) {
      window.location.href = '/dashboard';
      return;
    }

    boardTitleEl.textContent = board.name;
    document.title = `${board.name} — Mirro`;
    roleBadgeEl.textContent = board.role;
    canEdit = board.role === 'owner' || board.role === 'editor';
    addStickyBtn.style.display = canEdit ? '' : 'none';
    undoBtn.style.display = canEdit ? '' : 'none';
    redoBtn.style.display = canEdit ? '' : 'none';
    history.notify();

    await refreshBoard();
  } catch (err) {
    if (err.status === 401) {
      clearToken();
      window.location.href = '/login';
      return;
    }
    showToast(err.message || 'Could not load board');
  }
}

init();
