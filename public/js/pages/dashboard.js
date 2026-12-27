// Boards Hub controller for /dashboard.
// Loads dynamic templates from MySQL, creates boards, lists user boards, and confirms deletes.

const userNameEl = document.getElementById('userName');
const myActivityBtn = document.getElementById('myActivityBtn');
const logoutBtn = document.getElementById('logoutBtn');
const createBoardBtn = document.getElementById('createBoardBtn');
const workspacesBar = document.getElementById('workspacesBar');
const newWorkspaceBtn = document.getElementById('newWorkspaceBtn');
const renameWorkspaceBtn = document.getElementById('renameWorkspaceBtn');
const deleteWorkspaceBtn = document.getElementById('deleteWorkspaceBtn');
const boardsHeading = document.getElementById('boardsHeading');
const templatesGrid = document.getElementById('templatesGrid');
const boardsGrid = document.getElementById('boardsGrid');
const boardCountEl = document.getElementById('boardCount');
const templateCountEl = document.getElementById('templateCount');
const tabBoardsBtn = document.getElementById('tabBoardsBtn');
const tabTemplatesBtn = document.getElementById('tabTemplatesBtn');
const boardsPanel = document.getElementById('boardsPanel');
const templatesPanel = document.getElementById('templatesPanel');
const viewGridBtn = document.getElementById('viewGridBtn');
const viewListBtn = document.getElementById('viewListBtn');
const searchInput = document.getElementById('searchInput');
const toastEl = document.getElementById('toast');

let allWorkspaces = [];
let allBoards = [];
let activeFilter = sessionStorage.getItem('mirro_workspace') || 'all'; // 'all' | 'shared' | workspaceId
let activeViewTab = sessionStorage.getItem('mirro_hub_tab') === 'templates' ? 'templates' : 'boards';
let boardLayout = localStorage.getItem('mirro_board_layout') === 'list' ? 'list' : 'grid';
let openCardMenuEl = null;
let currentUserName = '';
let creating = false;
let toastTimer = null;
let notifCenter = null;
let notifSocket = null;
let notifReconnectTimer = null;
let notifReconnectDelay = 2000;
let notifStopped = false;
let refreshInFlight = false;
let refreshQueued = false;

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

function textPromptDialog({ titleText, hintText, initialValue = '', placeholder = '', saveLabel = 'Save', allowEmpty = false, emptyFallback = () => '' }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';

    const card = document.createElement('form');
    card.className = 'confirm-card';

    const title = document.createElement('h3');
    title.className = 'confirm-title';
    title.textContent = titleText;

    const hint = document.createElement('p');
    hint.className = 'confirm-message';
    hint.style.marginBottom = '12px';
    hint.textContent = hintText;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-input';
    input.maxLength = 120;
    input.value = initialValue;
    input.placeholder = placeholder;
    input.setAttribute('aria-label', titleText);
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
    saveBtn.textContent = saveLabel;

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
      const val = input.value.trim();
      if (!val && !allowEmpty) {
        input.focus();
        return;
      }
      close(val || emptyFallback());
    });
    document.addEventListener('keydown', onKeyDown);

    input.focus();
    input.select();
  });
}

function renameDialog(currentName) {
  return textPromptDialog({
    titleText: 'Rename board',
    hintText: 'Leave blank to use "Untitled" with the current date and time.',
    initialValue: currentName || '',
    placeholder: 'Board name...',
    saveLabel: 'Save Name',
    allowEmpty: true,
    emptyFallback: formatUntitledBoardName,
  });
}

function moveBoardDialog(board) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';

    const card = document.createElement('form');
    card.className = 'confirm-card';

    const title = document.createElement('h3');
    title.className = 'confirm-title';
    title.textContent = `Move "${board.name}"`;

    const hint = document.createElement('p');
    hint.className = 'confirm-message';
    hint.style.marginBottom = '12px';
    hint.textContent = 'Choose which workspace should hold this board.';

    const select = document.createElement('select');
    select.className = 'form-input';
    select.setAttribute('aria-label', 'Target workspace');
    select.style.marginBottom = '18px';

    for (const ws of allWorkspaces) {
      const opt = document.createElement('option');
      opt.value = ws.id;
      opt.textContent = ws.name;
      if (ws.id === board.workspaceId) opt.selected = true;
      select.appendChild(opt);
    }

    const actions = document.createElement('div');
    actions.className = 'confirm-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-outline';
    cancelBtn.textContent = 'Cancel';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn-primary';
    saveBtn.textContent = 'Move Board';

    actions.append(cancelBtn, saveBtn);
    card.append(title, hint, select, actions);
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
      close(select.value || null);
    });
    document.addEventListener('keydown', onKeyDown);

    select.focus();
  });
}

function getActiveWorkspace() {
  return allWorkspaces.find((w) => w.id === activeFilter) || null;
}

function setActiveFilter(next) {
  activeFilter = next;
  sessionStorage.setItem('mirro_workspace', next);
  renderWorkspaces();
  renderBoards();
}

function closeOpenCardMenu() {
  if (!openCardMenuEl) return;
  openCardMenuEl.hidden = true;
  const btn = openCardMenuEl.parentElement?.querySelector('.board-menu-btn');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  openCardMenuEl = null;
}

function setHubTab(tab) {
  activeViewTab = tab === 'templates' ? 'templates' : 'boards';
  sessionStorage.setItem('mirro_hub_tab', activeViewTab);
  closeOpenCardMenu();
  const isBoards = activeViewTab === 'boards';
  if (tabBoardsBtn) {
    tabBoardsBtn.classList.toggle('active', isBoards);
    tabBoardsBtn.setAttribute('aria-selected', String(isBoards));
  }
  if (tabTemplatesBtn) {
    tabTemplatesBtn.classList.toggle('active', !isBoards);
    tabTemplatesBtn.setAttribute('aria-selected', String(!isBoards));
  }
  if (boardsPanel) boardsPanel.hidden = !isBoards;
  if (templatesPanel) templatesPanel.hidden = isBoards;
}

function setBoardLayout(nextLayout) {
  boardLayout = nextLayout === 'list' ? 'list' : 'grid';
  localStorage.setItem('mirro_board_layout', boardLayout);
  const isList = boardLayout === 'list';
  boardsGrid.classList.toggle('list-view', isList);
  if (viewGridBtn) {
    viewGridBtn.classList.toggle('active', !isList);
    viewGridBtn.setAttribute('aria-pressed', String(!isList));
  }
  if (viewListBtn) {
    viewListBtn.classList.toggle('active', isList);
    viewListBtn.setAttribute('aria-pressed', String(isList));
  }
}

function renderWorkspaces() {
  if (activeFilter !== 'all' && activeFilter !== 'shared' && !getActiveWorkspace()) {
    activeFilter = 'all';
    sessionStorage.setItem('mirro_workspace', 'all');
  }

  workspacesBar.innerHTML = '';

  const makeTab = (id, label, count) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ws-tab${activeFilter === id ? ' active' : ''}`;

    const text = document.createElement('span');
    text.textContent = label;

    const badge = document.createElement('span');
    badge.className = 'ws-count';
    badge.textContent = String(count);

    btn.append(text, badge);
    btn.addEventListener('click', () => setActiveFilter(id));
    return btn;
  };

  workspacesBar.appendChild(makeTab('all', 'All', allBoards.length));

  for (const ws of allWorkspaces) {
    const count = allBoards.filter((b) => b.workspaceId === ws.id).length;
    workspacesBar.appendChild(makeTab(ws.id, ws.name, count));
  }

  const sharedCount = allBoards.filter((b) => b.role !== 'owner').length;
  workspacesBar.appendChild(makeTab('shared', 'Shared', sharedCount));

  const activeWs = getActiveWorkspace();
  const canManageWs = Boolean(activeWs && activeWs.role === 'owner');
  const ownedCount = allWorkspaces.filter((w) => w.role === 'owner').length;
  renameWorkspaceBtn.hidden = !canManageWs;
  deleteWorkspaceBtn.hidden = !(canManageWs && ownedCount > 1);
}

async function createBoard(name, templateId = null, isNewBlank = false) {
  if (creating) return;
  creating = true;
  createBoardBtn.disabled = true;
  try {
    const activeWs = getActiveWorkspace();
    const targetWsId = activeWs ? activeWs.id : allWorkspaces[0]?.id;
    const payload = { name: (name || '').trim() || formatUntitledBoardName() };
    if (templateId) payload.templateId = templateId;
    if (targetWsId) payload.workspaceId = targetWsId;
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
  const list = Array.isArray(templates) ? templates : [];
  if (templateCountEl) templateCountEl.textContent = String(list.length);
  templatesGrid.innerHTML = '';
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hub-empty';
    empty.textContent = 'No templates available yet.';
    templatesGrid.appendChild(empty);
    return;
  }

  for (const tpl of list) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hub-card template-card';

    const top = document.createElement('div');
    const cat = document.createElement('div');
    cat.className = 'card-kicker';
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

function formatCompactDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function renderBoards() {
  closeOpenCardMenu();
  const query = searchInput.value.trim().toLowerCase();
  const activeWs = getActiveWorkspace();

  if (activeFilter === 'shared') {
    boardsHeading.textContent = 'Shared with me';
  } else if (activeWs) {
    boardsHeading.textContent = activeWs.name;
  } else {
    boardsHeading.textContent = 'All Boards';
  }

  const filtered = allBoards.filter((b) => {
    if (activeFilter === 'shared' && b.role === 'owner') return false;
    if (activeWs && b.workspaceId !== activeWs.id) return false;
    return String(b.name || '').toLowerCase().includes(query);
  });

  boardCountEl.textContent = String(filtered.length);
  boardsGrid.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hub-empty';
    empty.textContent = query
      ? 'No boards match your search.'
      : activeFilter === 'shared'
        ? 'No boards have been shared with you yet.'
        : 'No boards here yet. Click + New board or pick a template.';
    boardsGrid.appendChild(empty);
    return;
  }

  for (const board of filtered) {
    const card = document.createElement('div');
    card.className = 'hub-card';

    const top = document.createElement('div');
    top.className = 'board-card-top';

    const link = document.createElement('a');
    link.href = `/board/${encodeURIComponent(board.id)}`;
    link.className = 'board-card-link';

    const title = document.createElement('h3');
    title.className = 'card-title';
    title.textContent = board.name;
    title.title = board.name;

    const count = Number(board.objectCount || 0);
    const metaParts = [board.role, `${count} ${count === 1 ? 'item' : 'items'}`];
    if (activeFilter === 'all' && board.workspaceName) {
      metaParts.push(board.workspaceName);
    }
    const dateLabel = formatCompactDate(board.updatedAt);
    if (dateLabel) metaParts.push(dateLabel);

    const meta = document.createElement('div');
    meta.className = 'card-meta';
    meta.textContent = metaParts.join(' · ');

    link.append(title, meta);

    if (board.role !== 'owner' && board.sharedByName) {
      const sharedMeta = document.createElement('div');
      sharedMeta.className = 'card-meta-sub';
      sharedMeta.textContent = `Shared by ${board.sharedByName}`;
      if (board.sharedByEmail) sharedMeta.title = board.sharedByEmail;
      link.appendChild(sharedMeta);
    }

    top.appendChild(link);

    if (board.role === 'owner') {
      const menuWrap = document.createElement('div');
      menuWrap.className = 'board-menu-wrap';

      const menuBtn = document.createElement('button');
      menuBtn.type = 'button';
      menuBtn.className = 'board-menu-btn';
      menuBtn.title = 'Board actions';
      menuBtn.setAttribute('aria-label', `Actions for ${board.name}`);
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.textContent = '⋯';

      const popover = document.createElement('div');
      popover.className = 'board-menu-popover';
      popover.hidden = true;
      popover.setAttribute('role', 'menu');

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'board-menu-item';
      renameBtn.setAttribute('role', 'menuitem');
      renameBtn.textContent = 'Rename';
      renameBtn.addEventListener('click', async () => {
        closeOpenCardMenu();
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
      popover.appendChild(renameBtn);

      if (allWorkspaces.length > 1) {
        const moveBtn = document.createElement('button');
        moveBtn.type = 'button';
        moveBtn.className = 'board-menu-item';
        moveBtn.setAttribute('role', 'menuitem');
        moveBtn.textContent = 'Move to workspace';
        moveBtn.addEventListener('click', async () => {
          closeOpenCardMenu();
          const targetWsId = await moveBoardDialog(board);
          if (!targetWsId || targetWsId === board.workspaceId) return;

          try {
            const res = await api(`/api/boards/${encodeURIComponent(board.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ workspaceId: targetWsId }),
            });
            board.workspaceId = res.board?.workspaceId || targetWsId;
            board.workspaceName = res.board?.workspaceName
              || allWorkspaces.find((w) => w.id === targetWsId)?.name
              || '';
            board.updatedAt = new Date().toISOString();
            renderWorkspaces();
            renderBoards();
            showToast(`Moved to "${board.workspaceName}".`);
          } catch (err) {
            showToast(err.message || 'Could not move board');
          }
        });
        popover.appendChild(moveBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'board-menu-item danger';
      delBtn.setAttribute('role', 'menuitem');
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        closeOpenCardMenu();
        const ok = await confirmDialog({
          title: `Delete "${board.name}"?`,
          message: 'This permanently deletes the board and all its sticky notes.',
          confirmText: 'Delete Board',
        });
        if (!ok) return;

        try {
          await api(`/api/boards/${encodeURIComponent(board.id)}`, { method: 'DELETE' });
          allBoards = allBoards.filter((b) => b.id !== board.id);
          renderWorkspaces();
          renderBoards();
          showToast('Board deleted.');
        } catch (err) {
          showToast(err.message || 'Could not delete board');
        }
      });
      popover.appendChild(delBtn);

      menuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = popover.hidden;
        closeOpenCardMenu();
        if (willOpen) {
          popover.hidden = false;
          menuBtn.setAttribute('aria-expanded', 'true');
          openCardMenuEl = popover;
        }
      });

      menuWrap.append(menuBtn, popover);
      top.appendChild(menuWrap);
    }

    card.appendChild(top);
    boardsGrid.appendChild(card);
  }
}

createBoardBtn.addEventListener('click', () => {
  createBoard(formatUntitledBoardName(), null, true);
});

if (tabBoardsBtn) tabBoardsBtn.addEventListener('click', () => setHubTab('boards'));
if (tabTemplatesBtn) tabTemplatesBtn.addEventListener('click', () => setHubTab('templates'));
if (viewGridBtn) viewGridBtn.addEventListener('click', () => setBoardLayout('grid'));
if (viewListBtn) viewListBtn.addEventListener('click', () => setBoardLayout('list'));

document.addEventListener('click', (e) => {
  if (openCardMenuEl && !openCardMenuEl.parentElement?.contains(e.target)) {
    closeOpenCardMenu();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeOpenCardMenu();
});

newWorkspaceBtn.addEventListener('click', async () => {
  const name = await textPromptDialog({
    titleText: 'New workspace',
    hintText: 'Group related boards together (for example, Design Team or College Project).',
    placeholder: 'Workspace name...',
    saveLabel: 'Create Workspace',
  });
  if (!name) return;

  try {
    const res = await api('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    allWorkspaces.push(res.workspace);
    setActiveFilter(res.workspace.id);
    showToast(`Workspace "${res.workspace.name}" created.`);
  } catch (err) {
    showToast(err.message || 'Could not create workspace');
  }
});

renameWorkspaceBtn.addEventListener('click', async () => {
  const ws = getActiveWorkspace();
  if (!ws) return;
  const nextName = await textPromptDialog({
    titleText: 'Rename workspace',
    hintText: 'Choose a new name for this workspace.',
    initialValue: ws.name,
    placeholder: 'Workspace name...',
    saveLabel: 'Save Name',
  });
  if (!nextName || nextName === ws.name) return;

  try {
    const res = await api(`/api/workspaces/${encodeURIComponent(ws.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: nextName }),
    });
    ws.name = res.workspace?.name || nextName;
    allBoards.forEach((b) => {
      if (b.workspaceId === ws.id) b.workspaceName = ws.name;
    });
    renderWorkspaces();
    renderBoards();
    showToast('Workspace renamed.');
  } catch (err) {
    showToast(err.message || 'Could not rename workspace');
  }
});

deleteWorkspaceBtn.addEventListener('click', async () => {
  const ws = getActiveWorkspace();
  if (!ws) return;
  const ok = await confirmDialog({
    title: `Delete "${ws.name}"?`,
    message: 'Boards inside this workspace will safely move to another workspace instead of being deleted.',
    confirmText: 'Delete Workspace',
  });
  if (!ok) return;

  try {
    const res = await api(`/api/workspaces/${encodeURIComponent(ws.id)}`, { method: 'DELETE' });
    const fallbackId = res.fallbackWorkspaceId;
    const fallbackWs = allWorkspaces.find((w) => w.id === fallbackId);
    allWorkspaces = allWorkspaces.filter((w) => w.id !== ws.id);
    allBoards.forEach((b) => {
      if (b.workspaceId === ws.id) {
        b.workspaceId = fallbackId;
        b.workspaceName = fallbackWs?.name || '';
      }
    });
    setActiveFilter(fallbackId || 'all');
    showToast('Workspace deleted.');
  } catch (err) {
    showToast(err.message || 'Could not delete workspace');
  }
});

searchInput.addEventListener('input', renderBoards);

myActivityBtn.addEventListener('click', () => {
  openUserAuditModal({
    userName: currentUserName,
    onToast: showToast,
  });
});

function disconnectNotificationSocket() {
  notifStopped = true;
  if (notifReconnectTimer) {
    clearTimeout(notifReconnectTimer);
    notifReconnectTimer = null;
  }
  if (notifSocket) {
    const ws = notifSocket;
    notifSocket = null;
    try {
      ws.close();
    } catch {
      // Ignore close errors during navigation/logout
    }
  }
}

async function refreshDashboardData() {
  if (refreshInFlight) {
    refreshQueued = true;
    return;
  }
  refreshInFlight = true;
  try {
    const me = await api('/api/auth/me');
    currentUserName = me.user.name || me.user.email || '';
    userNameEl.textContent = me.user.name || me.user.email || '';
    userNameEl.title = me.user.email || '';
    allWorkspaces = me.workspaces || [];
    allBoards = me.boards || [];
    renderWorkspaces();
    renderBoards();
  } catch (err) {
    if (err?.status === 401) {
      disconnectNotificationSocket();
      clearToken();
      window.location.href = '/login';
    }
  } finally {
    refreshInFlight = false;
    if (refreshQueued) {
      refreshQueued = false;
      refreshDashboardData();
    }
  }
}

function scheduleNotificationReconnect() {
  if (notifStopped || !getToken() || notifReconnectTimer) return;
  const delay = notifReconnectDelay;
  notifReconnectDelay = Math.min(15000, notifReconnectDelay * 2);
  notifReconnectTimer = setTimeout(() => {
    notifReconnectTimer = null;
    connectNotificationSocket();
  }, delay);
}

function connectNotificationSocket() {
  const token = getToken();
  if (notifStopped || !token || typeof WebSocket === 'undefined') return;
  if (notifSocket && (notifSocket.readyState === WebSocket.OPEN || notifSocket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${protocol}//${window.location.host}/ws/notifications?token=${encodeURIComponent(token)}`;
  let ws;
  try {
    ws = new WebSocket(url);
  } catch {
    scheduleNotificationReconnect();
    return;
  }
  notifSocket = ws;

  ws.addEventListener('open', () => {
    notifReconnectDelay = 2000;
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(String(event.data || ''));
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'notification:new' && msg.notification) {
      if (notifCenter) notifCenter.pushLive(msg.notification);
      if (msg.notification.type === 'board_invite' || msg.notification.type === 'role_updated') {
        refreshDashboardData();
      }
      return;
    }

    if (msg.type === 'boards:changed') {
      refreshDashboardData();
      if (msg.reason === 'removed') {
        showToast('Access to a board was removed.');
      }
    }
  });

  ws.addEventListener('close', () => {
    if (notifSocket === ws) notifSocket = null;
    scheduleNotificationReconnect();
  });

  ws.addEventListener('error', () => {
    // Wait for close event to trigger backoff reconnect
  });
}

logoutBtn.addEventListener('click', async () => {
  disconnectNotificationSocket();
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // Ignore logout errors if token already expired
  } finally {
    clearToken();
    window.location.href = '/login';
  }
});

window.addEventListener('beforeunload', () => {
  disconnectNotificationSocket();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden || notifStopped || !getToken()) return;
  if (!notifSocket || notifSocket.readyState === WebSocket.CLOSED) {
    notifReconnectDelay = 2000;
    connectNotificationSocket();
    refreshDashboardData();
    if (notifCenter) notifCenter.refresh();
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
    userNameEl.textContent = me.user.name || me.user.email || '';
    userNameEl.title = me.user.email || '';
    allWorkspaces = me.workspaces || [];
    allBoards = me.boards || [];
    setHubTab(activeViewTab);
    setBoardLayout(boardLayout);
    renderWorkspaces();
    renderBoards();

    if (typeof createNotificationCenter === 'function') {
      notifCenter = createNotificationCenter({
        buttonEl: document.getElementById('notifBtn'),
        badgeEl: document.getElementById('notifBadge'),
        popoverEl: document.getElementById('notifPopover'),
        onToast: showToast,
      });
      notifCenter.refresh();
    }

    connectNotificationSocket();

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
