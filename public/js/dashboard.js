// Boards Hub controller for /dashboard.
// Loads dynamic templates from MySQL, creates boards, lists user boards, and confirms deletes.

const userNameEl = document.getElementById('userName');
const logoutBtn = document.getElementById('logoutBtn');
const createBoardForm = document.getElementById('createBoardForm');
const boardNameInput = document.getElementById('boardNameInput');
const createBoardBtn = document.getElementById('createBoardBtn');
const templatesGrid = document.getElementById('templatesGrid');
const boardsGrid = document.getElementById('boardsGrid');
const boardCountEl = document.getElementById('boardCount');
const searchInput = document.getElementById('searchInput');
const toastEl = document.getElementById('toast');

let allBoards = [];
let creating = false;
let toastTimer = null;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

async function createBoard(name, templateId = null) {
  if (creating) return;
  creating = true;
  createBoardBtn.disabled = true;
  try {
    const payload = { name: (name || '').trim() };
    if (templateId) payload.templateId = templateId;
    const res = await api('/api/boards', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    window.location.href = `/board/${encodeURIComponent(res.board.id)}`;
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
      const customName = boardNameInput.value.trim() || tpl.name;
      createBoard(customName, tpl.id);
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

createBoardForm.addEventListener('submit', (e) => {
  e.preventDefault();
  createBoard(boardNameInput.value.trim() || 'Untitled Board');
});

searchInput.addEventListener('input', renderBoards);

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
