// Shared Activity & Audit Log slide-over drawer.
// - openActivityModal(): board-scoped logs visible to all members of that board (/board/:id).
// - openUserAuditModal(): private app-wide logs visible only to the signed-in user (/dashboard).
// Uses safe DOM APIs only (textContent), zero innerHTML injection of user data.

function formatLogRelativeTime(tsMs) {
  const diffSec = Math.max(0, Math.round((Date.now() - Number(tsMs || 0)) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(Number(tsMs)).toLocaleDateString();
}

function formatLogExactTime(tsMs) {
  const d = new Date(Number(tsMs || 0));
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getLogInitials(name) {
  const parts = String(name || 'U').trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] || 'U').toUpperCase() + (parts[1]?.[0] || '').toUpperCase();
}

function getActionBadge(action) {
  const prefix = String(action || '').split('.')[0];
  const map = {
    auth: { label: 'Account', color: '#4f46e5' },
    workspace: { label: 'Workspace', color: '#0f766e' },
    board: { label: 'Board', color: '#0284c7' },
    object: { label: 'Note', color: '#d97706' },
    member: { label: 'Member', color: '#059669' },
    share: { label: 'Share', color: '#7c3aed' },
    ai: { label: 'AI', color: '#2563eb' },
  };
  return map[prefix] || { label: 'Event', color: '#64748b' };
}

function openLogsDrawer({ heading, subheading, endpoint, mode, emptyText, onToast = () => {} }) {
  const existing = document.querySelector('.activity-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.className = 'activity-overlay';

  const drawer = document.createElement('aside');
  drawer.className = 'activity-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-label', heading);

  const header = document.createElement('div');
  header.className = 'activity-header';

  const titleWrap = document.createElement('div');
  const title = document.createElement('h3');
  title.className = 'activity-title';
  title.textContent = heading;
  const subtitle = document.createElement('p');
  subtitle.className = 'activity-subtitle';
  subtitle.textContent = subheading;
  titleWrap.append(title, subtitle);

  const headerActions = document.createElement('div');
  headerActions.className = 'activity-header-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'btn-outline';
  refreshBtn.textContent = 'Refresh';
  refreshBtn.style.padding = '5px 10px';
  refreshBtn.style.fontSize = '12px';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn-ghost';
  closeBtn.textContent = '×';
  closeBtn.title = 'Close';
  closeBtn.style.fontSize = '18px';
  closeBtn.style.lineHeight = '1';

  headerActions.append(refreshBtn, closeBtn);
  header.append(titleWrap, headerActions);

  const body = document.createElement('div');
  body.className = 'activity-body';

  const list = document.createElement('div');
  list.className = 'activity-list';
  body.appendChild(list);

  drawer.append(header, body);
  overlay.appendChild(drawer);
  document.body.appendChild(overlay);

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') close();
  };

  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKeyDown);

  function renderLogs(logs) {
    list.innerHTML = '';
    if (!logs || logs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'activity-empty';
      empty.textContent = emptyText;
      list.appendChild(empty);
      return;
    }

    for (const entry of logs) {
      const row = document.createElement('div');
      row.className = 'activity-row';

      const avatar = document.createElement('div');
      avatar.className = 'log-avatar';

      const content = document.createElement('div');
      content.className = 'activity-content';

      const topLine = document.createElement('div');
      topLine.className = 'activity-top';

      const who = document.createElement('span');
      who.className = 'activity-who';

      if (mode === 'user') {
        const badge = getActionBadge(entry.action);
        avatar.style.backgroundColor = badge.color;
        avatar.textContent = badge.label.slice(0, 1);
        who.textContent = badge.label;
      } else {
        avatar.style.backgroundColor = entry.userColor || '#64748b';
        avatar.textContent = getLogInitials(entry.userName || entry.userEmail || 'U');
        who.textContent = entry.userName || entry.userEmail || 'Deleted user';
      }

      const when = document.createElement('span');
      when.className = 'activity-when';
      when.textContent = formatLogRelativeTime(entry.createdAt);
      when.title = formatLogExactTime(entry.createdAt);

      topLine.append(who, when);

      const what = document.createElement('div');
      what.className = 'activity-what';
      what.textContent = entry.details || entry.action;

      content.append(topLine, what);

      if (mode === 'user' && entry.boardName) {
        const boardTag = document.createElement('div');
        boardTag.className = 'activity-board-tag';
        boardTag.textContent = `Board: ${entry.boardName}`;
        content.appendChild(boardTag);
      }

      const exact = document.createElement('div');
      exact.className = 'activity-exact';
      exact.textContent = formatLogExactTime(entry.createdAt);
      content.appendChild(exact);

      row.append(avatar, content);
      list.appendChild(row);
    }
  }

  async function loadLogs() {
    refreshBtn.disabled = true;
    list.innerHTML = '';
    const loading = document.createElement('p');
    loading.className = 'activity-empty';
    loading.textContent = 'Loading activity…';
    list.appendChild(loading);

    try {
      const data = await api(endpoint);
      renderLogs(data.logs || []);
    } catch (err) {
      list.innerHTML = '';
      const errorMsg = document.createElement('p');
      errorMsg.className = 'activity-empty';
      errorMsg.textContent = err.message || 'Could not load activity logs.';
      list.appendChild(errorMsg);
      onToast(err.message || 'Could not load activity logs');
    } finally {
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener('click', loadLogs);
  loadLogs();
}

function openActivityModal({ boardId, boardName, onToast = () => {} }) {
  openLogsDrawer({
    heading: 'Board Activity',
    subheading: boardName || 'Shared board history',
    endpoint: `/api/boards/${encodeURIComponent(boardId)}/logs?limit=100`,
    mode: 'board',
    emptyText: 'No activity recorded for this board yet.',
    onToast,
  });
}

function openUserAuditModal({ userName, onToast = () => {} }) {
  openLogsDrawer({
    heading: 'My Activity',
    subheading: userName ? `Private log for ${userName}` : 'Your private account history',
    endpoint: '/api/audit-logs?limit=100',
    mode: 'user',
    emptyText: 'No account activity recorded yet.',
    onToast,
  });
}
