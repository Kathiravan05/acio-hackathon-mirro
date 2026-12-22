// Boards Hub controller for /dashboard.
// Loads dynamic templates from MySQL, creates boards, lists user boards, and confirms deletes.

const userNameEl = document.getElementById('userName');
const myActivityBtn = document.getElementById('myActivityBtn');
const logoutBtn = document.getElementById('logoutBtn');
const createBoardBtn = document.getElementById('createBoardBtn');
const templatesGrid = document.getElementById('templatesGrid');
const boardsGrid = document.getElementById('boardsGrid');
const boardCountEl = document.getElementById('boardCount');
const searchInput = document.getElementById('searchInput');
const toastEl = document.getElementById('toast');

let allBoards = [];
let currentUserName = '';
let creating = false;
let toastTimer = null;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function formatUntitledBoardName(date = new Date()) {
  const d = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const t = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `Untitled - ${d} ${t}`;
}

function renameDialog(currentName) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';

    const card = document.createElement('form');
    card.className = 'confirm-card';

    const title = document.createElement('h3');
    title.className = 'confirm-title';
    title.textContent = 'Rename board';

    const hint = document.createElement('p');
    hint.className = 'confirm-message';
    hint.style.marginBottom = '12px';
    hint.textContent = 'Leave blank to use "Untitled" with the current date and time.';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-input';
    input.maxLength = 120;
    input.value = currentName || '';
    input.placeholder = 'Board name...';
    input.setAttribute('aria-label', 'Board name');
    input.style.marginBottom = '18px';

    const actions = document.createElement('div');
    actions.className = 'confirm-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-outline';
    cancelBtn.textContent = 'Cancel';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn-primary';
    saveBtn.textContent = 'Save Name';

    actions.append(cancelBtn, saveBtn);
    card.append(title, hint, input, actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const close = (value) => {
      document.removeEventListener('keydown', onKeyDown);
      overlay.remove();
      resolve(value);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') close(null);
    };

    cancelBtn.addEventListener('click', () => close(null));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close(null);
    });
    card.addEventListener('submit', (e) => {
      e.preventDefault();
      close(input.value.trim() || formatUntitledBoardName());
    });
    document.addEventListener('keydown', onKeyDown);

    input.focus();
    input.select();
  });
}

async function createBoard(name, templateId = null, isNewBlank = false) {
  if (creating) return;
  creating = true;
  createBoardBtn.disabled = true;
  try {
    const payload = { name: (name || '').trim() || formatUntitledBoardName() };
    if (templateId) payload.templateId = templateId;
    const res = await api('/api/boards', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const suffix = isNewBlank ? '?new=1' : '';
    window.location.href = `/board/${encodeURIComponent(res.board.id)}${suffix}`;
  } catch (err) {
    showToast(err.message || 'Could not create board');
    creating = false;
    createBoardBtn.disabled = false;
  }
}

function renderTemplates(templates) {
  templatesGrid.innerHTML = '';
  if (!templates || templates.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hub-empty';
    empty.textContent = 'No active templates found in MySQL yet.';
    templatesGrid.appendChild(empty);
    return;
  }

  for (const tpl of templates) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hub-card template-card';

    const top = document.createElement('div');
    const cat = document.createElement('div');
    cat.className = 'card-meta';
    cat.textContent = tpl.category || 'Template';

    const title = document.createElement('h3');
    title.className = 'card-title';
    title.textContent = tpl.name;

    const desc = document.createElement('p');
    desc.className = 'card-desc';
    desc.textContent = tpl.description || 'Start with a ready-made board layout.';

    top.append(cat, title, desc);

    const link = document.createElement('div');
    link.className = 'card-link';
    link.textContent = 'Use template →';

    btn.append(top, link);
    btn.addEventListener('click', () => {
      createBoard(tpl.name, tpl.id, false);
    });

    templatesGrid.appendChild(btn);
  }
}

function renderBoards() {
  const query = searchInput.value.trim().toLowerCase();
  const filtered = allBoards.filter((b) => String(b.name || '').toLowerCase().includes(query));
  boardCountEl.textContent = String(filtered.length);
  boardsGrid.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hub-empty';
    empty.textContent = query
      ? 'No boards match your filter.'
      : 'You have no boards yet. Create a blank board or pick a template above.';
    boardsGrid.appendChild(empty);
    return;
  }

  for (const board of filtered) {
    const card = document.createElement('div');
    card.className = 'hub-card';

    const top = document.createElement('div');
    const title = document.createElement('h3');
    title.className = 'card-title';
    title.textContent = board.name;

    const meta = document.createElement('div');
    meta.className = 'card-meta';
    meta.style.marginTop = '8px';
    const count = Number(board.objectCount || 0);
    meta.textContent = `${board.role} · ${count} ${count === 1 ? 'note' : 'notes'}`;
    top.append(title, meta);

    const footer = document.createElement('div');
    footer.className = 'card-footer';

    const updated = document.createElement('span');
    updated.className = 'card-meta';
    updated.textContent = board.updatedAt
      ? `Updated ${new Date(board.updatedAt).toLocaleDateString()}`
      : '';

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    if (board.role === 'owner') {
      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'btn-ghost';
      renameBtn.textContent = 'Rename';
      renameBtn.addEventListener('click', async () => {
        const nextName = await renameDialog(board.name);
        if (!nextName || nextName === board.name) return;

        try {
          const res = await api(`/api/boards/${encodeURIComponent(board.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ name: nextName }),
          });
          board.name = res.board?.name || nextName;
          board.updatedAt = new Date().toISOString();
          renderBoards();
          showToast('Board renamed.');
        } catch (err) {
          showToast(err.message || 'Could not rename board');
        }
      });
      actions.appendChild(renameBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger-ghost';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: `Delete "${board.name}"?`,
          message: 'This permanently deletes the board and all its sticky notes.',
          confirmText: 'Delete Board',
        });
        if (!ok) return;

        try {
          await api(`/api/boards/${encodeURIComponent(board.id)}`, { method: 'DELETE' });
          allBoards = allBoards.filter((b) => b.id !== board.id);
          renderBoards();
          showToast('Board deleted.');
        } catch (err) {
          showToast(err.message || 'Could not delete board');
        }
      });
      actions.appendChild(delBtn);
    }

    const openLink = document.createElement('a');
    openLink.href = `/board/${encodeURIComponent(board.id)}`;
    openLink.className = 'card-link';
    openLink.style.padding = '6px 10px';
    openLink.textContent = 'Open →';
    actions.appendChild(openLink);

    footer.append(updated, actions);
    card.append(top, footer);
    boardsGrid.appendChild(card);
  }
}

createBoardBtn.addEventListener('click', () => {
  createBoard(formatUntitledBoardName(), null, true);
});

searchInput.addEventListener('input', renderBoards);

myActivityBtn.addEventListener('click', () => {
  openUserAuditModal({
    userName: currentUserName,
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

async function init() {
  if (!getToken()) {
    window.location.href = '/login';
    return;
  }
  try {
    const me = await api('/api/auth/me');
    document.body.classList.remove('auth-pending');
    currentUserName = me.user.name || me.user.email || '';
    userNameEl.textContent = `${me.user.name} (${me.user.email})`;
    allBoards = me.boards || [];
    renderBoards();

    try {
      const tplData = await api('/api/templates');
      renderTemplates(tplData.templates || []);
    } catch (err) {
      renderTemplates([]);
      showToast(err.message || 'Could not load templates');
    }
  } catch {
    clearToken();
    window.location.href = '/login';
  }
}

init();
