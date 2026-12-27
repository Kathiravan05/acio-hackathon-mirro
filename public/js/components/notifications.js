// Reusable Notification Bell component for dashboard & board topbars (M5).
// Uses safe DOM APIs (textContent only) — never injects raw HTML.

function formatNotifTime(ts) {
  const diffSec = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(Number(ts)).toLocaleDateString();
}

function createNotificationCenter({ buttonEl, badgeEl, popoverEl, onNavigate, onToast } = {}) {
  let notifications = [];
  let unreadCount = 0;
  let open = false;

  function renderBadge() {
    if (!badgeEl) return;
    if (unreadCount > 0) {
      badgeEl.hidden = false;
      badgeEl.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    } else {
      badgeEl.hidden = true;
      badgeEl.textContent = '';
    }
  }

  function renderPopover() {
    if (!popoverEl) return;
    popoverEl.textContent = '';

    const header = document.createElement('div');
    header.className = 'notif-header';

    const title = document.createElement('span');
    title.className = 'notif-title';
    title.textContent = unreadCount > 0 ? `Notifications (${unreadCount})` : 'Notifications';
    header.appendChild(title);

    if (unreadCount > 0) {
      const markAll = document.createElement('button');
      markAll.type = 'button';
      markAll.className = 'notif-mark-all';
      markAll.textContent = 'Mark all read';
      markAll.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await api('/api/notifications/read-all', { method: 'POST' });
          notifications = notifications.map((n) => ({ ...n, isRead: true }));
          unreadCount = 0;
          renderBadge();
          renderPopover();
        } catch (err) {
          if (typeof onToast === 'function') onToast(err.message || 'Could not update notifications');
        }
      });
      header.appendChild(markAll);
    }
    popoverEl.appendChild(header);

    const list = document.createElement('div');
    list.className = 'notif-list';

    if (notifications.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'notif-empty';
      empty.textContent = 'No notifications yet.';
      list.appendChild(empty);
      popoverEl.appendChild(list);
      return;
    }

    for (const item of notifications) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = item.isRead ? 'notif-item' : 'notif-item unread';

      const t = document.createElement('span');
      t.className = 'notif-item-title';
      t.textContent = item.title || 'Notification';
      btn.appendChild(t);

      if (item.body) {
        const b = document.createElement('span');
        b.className = 'notif-item-body';
        b.textContent = item.body;
        btn.appendChild(b);
      }

      const meta = document.createElement('span');
      meta.className = 'notif-item-meta';
      const label = item.type === 'mention'
        ? '@mention'
        : item.type === 'comment_reply'
          ? 'Reply'
          : item.type === 'board_invite'
            ? 'Invite'
            : item.type === 'role_updated'
              ? 'Role updated'
              : 'Update';
      meta.textContent = `${label} · ${formatNotifTime(item.createdAt)}`;
      btn.appendChild(meta);

      btn.addEventListener('click', async () => {
        if (!item.isRead) {
          try {
            const res = await api(`/api/notifications/${encodeURIComponent(item.id)}/read`, { method: 'POST' });
            item.isRead = true;
            unreadCount = Number(res.unreadCount ?? Math.max(0, unreadCount - 1));
            renderBadge();
          } catch {
            // Proceed to navigation even if mark-read fails transiently
          }
        }
        close();
        if (typeof onNavigate === 'function') {
          onNavigate(item);
        } else if (item.boardId) {
          const suffix = item.commentId ? `?comment=${encodeURIComponent(item.commentId)}` : '';
          window.location.href = `/board/${encodeURIComponent(item.boardId)}${suffix}`;
        }
      });

      list.appendChild(btn);
    }

    popoverEl.appendChild(list);
  }

  async function refresh() {
    try {
      const data = await api('/api/notifications?limit=40');
      notifications = Array.isArray(data.notifications) ? data.notifications : [];
      unreadCount = Number(data.unreadCount || 0);
      renderBadge();
      if (open) renderPopover();
    } catch {
      // Ignore silently so transient network blips never block page load
    }
  }

  function close() {
    open = false;
    if (popoverEl) popoverEl.hidden = true;
  }

  function toggle(e) {
    if (e) e.stopPropagation();
    open = !open;
    if (popoverEl) popoverEl.hidden = !open;
    if (open) {
      renderPopover();
      refresh();
    }
  }

  function pushLive(notification) {
    if (!notification || !notification.id) return;
    if (notifications.some((n) => n.id === notification.id)) return;
    notifications.unshift(notification);
    unreadCount += 1;
    renderBadge();
    if (open) renderPopover();
    if (typeof onToast === 'function' && notification.title) {
      onToast(notification.title);
    }
  }

  if (buttonEl) {
    buttonEl.addEventListener('click', toggle);
  }
  document.addEventListener('click', (e) => {
    if (!open || !popoverEl) return;
    if (!popoverEl.contains(e.target) && (!buttonEl || !buttonEl.contains(e.target))) {
      close();
    }
  });

  return { refresh, pushLive, close, getUnreadCount: () => unreadCount };
}
