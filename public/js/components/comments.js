// Threaded Comments, Object Pins & @mentions slide-over drawer (M5).
// All user content is rendered strictly with safe DOM APIs (textContent only).

function formatCommentTime(ts) {
  const diffSec = Math.max(0, Math.round((Date.now() - Number(ts || 0)) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(Number(ts)).toLocaleDateString();
}

function formatMentionHandle(member) {
  const cleaned = String(member?.name || '')
    .trim()
    .replace(/\s+/g, '.')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '');
  return cleaned;
}

function appendCommentBodyWithMentions(parentEl, text, mentions = [], boardMembers = []) {
  const source = String(text || '');
  const handleCounts = new Map();
  for (const bm of boardMembers) {
    const h = formatMentionHandle(bm).toLowerCase();
    if (h) handleCounts.set(h, (handleCounts.get(h) || 0) + 1);
  }
  const mentionMap = new Map();
  if (Array.isArray(mentions)) {
    for (const m of mentions) {
      if (m?.email && m?.name) {
        const handle = formatMentionHandle(m);
        const isDuplicate = handle && (handleCounts.get(handle.toLowerCase()) || 0) > 1;
        // Keep the email visible when two board members share the same display name
        mentionMap.set(String(m.email).toLowerCase(), isDuplicate ? m.email : (handle || m.name));
      }
    }
  }
  const regex = /(@[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|@[A-Za-z0-9._-]+)/g;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(source)) !== null) {
    if (match.index > lastIndex) {
      parentEl.appendChild(document.createTextNode(source.slice(lastIndex, match.index)));
    }
    const raw = match[0];
    const lookupKey = raw.slice(1).toLowerCase();
    const isAllToken = lookupKey === 'all' || lookupKey === 'everyone';
    const displayLabel = (!isAllToken && mentionMap.get(lookupKey)) ? `@${mentionMap.get(lookupKey)}` : raw;
    const chip = document.createElement('span');
    chip.className = isAllToken ? 'comment-mention-chip comment-mention-all-chip' : 'comment-mention-chip';
    chip.textContent = displayLabel;
    if (isAllToken) {
      chip.title = 'Mentioned all board members';
    } else if (displayLabel !== raw) {
      chip.title = raw.slice(1);
    }
    parentEl.appendChild(chip);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < source.length) {
    parentEl.appendChild(document.createTextNode(source.slice(lastIndex)));
  }
}

function getInitials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function createCommentsController({
  boardId,
  countBadgeEl,
  onCommentsChanged,
  onJumpToAnchor,
  onHoverAnchor,
  onClose,
  hasObject,
  onToast,
} = {}) {
  let comments = [];
  let members = [];
  let currentUserId = '';
  let currentRole = 'viewer';
  let canComment = false;
  let isOwner = false;

  let backdrop = null;
  let listEl = null;
  let composerErrorEl = null;
  let targetChipEl = null;
  let textareaEl = null;
  let mentionMenuEl = null;
  let submitBtnEl = null;
  let activeFilter = 'open'; // 'open' | 'all' | 'resolved' | 'object'
  let activeTarget = null; // { parentId?, objectId?, anchorX?, anchorY?, label? }
  let scopedObjectId = null;
  let scopedObjectLabel = '';
  let highlightCommentId = null;
  let editingCommentId = null;
  let activeMentionQuery = null; // { start, end, query }
  let activeMentionIndex = 0;
  const expandedThreadIds = new Set();

  function setRole(role, userId = '') {
    currentRole = String(role || 'viewer');
    const prevUserId = currentUserId;
    if (userId) currentUserId = String(userId);
    canComment = ['commenter', 'editor', 'owner'].includes(currentRole);
    isOwner = currentRole === 'owner';
    if (currentUserId !== prevUserId) notifyChange();
    if (backdrop) renderDrawerContent();
  }

  function getOpenThreadCount() {
    return comments.filter((c) => !c.parentId && !c.isResolved).length;
  }

  function updateCountBadge() {
    if (!countBadgeEl) return;
    const count = getOpenThreadCount();
    if (count > 0) {
      countBadgeEl.hidden = false;
      countBadgeEl.textContent = count > 99 ? '99+' : String(count);
    } else {
      countBadgeEl.hidden = true;
      countBadgeEl.textContent = '';
    }
  }

  function notifyChange() {
    updateCountBadge();
    if (typeof onCommentsChanged === 'function') {
      onCommentsChanged(getOpenPinSummary());
    }
  }

  function isThreadMentionPendingForUser(root, replies, userId) {
    if (!userId || !root || root.isResolved) return false;
    const uid = String(userId);
    const timeline = [root, ...(replies || [])].sort(
      (a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0)
    );
    let lastMentionIdx = -1;
    let lastReplyIdx = -1;
    for (let i = 0; i < timeline.length; i += 1) {
      const item = timeline[i];
      const authorId = String(item.authorId || '');
      if (authorId === uid && i > 0) {
        lastReplyIdx = i;
      }
      if (authorId !== uid && Array.isArray(item.mentions)) {
        const tagged = item.mentions.some((m) => String(m?.id || m?.userId || '') === uid);
        if (tagged) lastMentionIdx = i;
      }
    }
    return lastMentionIdx >= 0 && lastReplyIdx < lastMentionIdx;
  }

  function getOpenPinSummary() {
    const repliesByParent = new Map();
    for (const c of comments) {
      if (!c.parentId) continue;
      const arr = repliesByParent.get(c.parentId) || [];
      arr.push(c);
      repliesByParent.set(c.parentId, arr);
    }

    const byObject = new Map();
    const canvasPins = [];
    for (const c of comments) {
      if (c.parentId || c.isResolved) continue;
      const pendingMention = isThreadMentionPendingForUser(c, repliesByParent.get(c.id), currentUserId);
      if (c.objectId) {
        const entry = byObject.get(c.objectId) || {
          count: 0,
          firstCommentId: c.id,
          hasPendingMention: false,
        };
        entry.count += 1;
        if (pendingMention) entry.hasPendingMention = true;
        byObject.set(c.objectId, entry);
      } else if (c.anchorX !== null && c.anchorY !== null) {
        canvasPins.push({
          commentId: c.id,
          x: Number(c.anchorX),
          y: Number(c.anchorY),
          authorColor: c.authorColor || '#2563EB',
          authorName: c.authorName || 'Collaborator',
          hasPendingMention: pendingMention,
        });
      }
    }
    return { byObject, canvasPins };
  }

  async function load() {
    if (!boardId) return;
    try {
      const data = await api(`/api/boards/${encodeURIComponent(boardId)}/comments`);
      comments = Array.isArray(data.comments) ? data.comments : [];
      members = Array.isArray(data.members) ? data.members : [];
      notifyChange();
      if (backdrop) renderThreads();
    } catch {
      // Ignore silently on background load
    }
  }

  function handleWsEvent(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'comment:reload') {
      if (scopedObjectId && typeof hasObject === 'function' && !hasObject(scopedObjectId)) {
        scopedObjectId = null;
        scopedObjectLabel = '';
        activeTarget = null;
        if (activeFilter === 'object') activeFilter = 'open';
        if (backdrop) renderDrawerContent();
      }
      load();
      return;
    }
    if (msg.type === 'comment:created' && msg.comment) {
      if (!comments.some((c) => c.id === msg.comment.id)) {
        comments.push(msg.comment);
      }
      notifyChange();
      if (backdrop) renderThreads();
      return;
    }
    if ((msg.type === 'comment:updated' || msg.type === 'comment:resolved') && msg.comment) {
      const idx = comments.findIndex((c) => c.id === msg.comment.id);
      if (idx >= 0) comments[idx] = msg.comment;
      else comments.push(msg.comment);
      notifyChange();
      if (backdrop) renderThreads();
      return;
    }
    if (msg.type === 'comment:deleted' && msg.commentId) {
      comments = comments.filter((c) => c.id !== msg.commentId && c.parentId !== msg.commentId);
      notifyChange();
      if (backdrop) renderThreads();
    }
  }

  function setError(message) {
    if (!composerErrorEl) return;
    if (!message) {
      composerErrorEl.hidden = true;
      composerErrorEl.textContent = '';
      return;
    }
    composerErrorEl.hidden = false;
    composerErrorEl.textContent = message;
  }

  function updateTargetChip() {
    if (!targetChipEl) return;
    targetChipEl.textContent = '';
    if (!activeTarget && !editingCommentId) {
      targetChipEl.hidden = true;
      return;
    }
    targetChipEl.hidden = false;
    const label = document.createElement('span');
    if (editingCommentId) {
      const target = comments.find((c) => c.id === editingCommentId);
      label.textContent = target?.parentId ? 'Editing reply' : 'Editing comment';
    } else if (activeTarget.parentId) {
      label.textContent = 'Replying to thread';
    } else if (activeTarget.objectId) {
      label.textContent = activeTarget.label || 'Pinned to selected object';
    } else if (activeTarget.anchorX !== null && activeTarget.anchorY !== null) {
      label.textContent = `Pinned on canvas (${Math.round(activeTarget.anchorX)}, ${Math.round(activeTarget.anchorY)})`;
    } else {
      targetChipEl.hidden = true;
      return;
    }
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'comment-action-btn';
    clearBtn.textContent = '×';
    clearBtn.addEventListener('click', () => {
      activeTarget = null;
      editingCommentId = null;
      if (textareaEl) textareaEl.value = '';
      if (submitBtnEl) submitBtnEl.textContent = 'Post';
      setError('');
      updateTargetChip();
    });
    targetChipEl.appendChild(label);
    targetChipEl.appendChild(clearBtn);
  }

  function hideMentionMenu() {
    activeMentionQuery = null;
    if (mentionMenuEl) {
      mentionMenuEl.hidden = true;
      mentionMenuEl.textContent = '';
    }
  }

  function getFilteredMembers(query) {
    const q = String(query || '').toLowerCase();
    const uid = currentUserId ? String(currentUserId) : '';
    const otherMembers = members.filter((m) => !uid || String(m.id || '') !== uid);
    const results = [];
    if (otherMembers.length > 0 && (!q || 'all'.includes(q) || 'everyone'.includes(q))) {
      const otherLabel = otherMembers.length === 1 ? '1 other' : `${otherMembers.length} others`;
      results.push({
        id: '__all__',
        isAll: true,
        name: '@all',
        email: `Notify everyone (${otherLabel})`,
      });
    }
    for (const m of otherMembers) {
      if (!q
        || String(m.name || '').toLowerCase().includes(q)
        || String(m.email || '').toLowerCase().includes(q)) {
        results.push(m);
      }
    }
    return results;
  }

  function getInsertMentionToken(member) {
    if (member?.isAll) return '@all ';
    const handle = formatMentionHandle(member);
    if (!handle) return `@${member.email} `;
    const handleKey = handle.toLowerCase();
    const matchesCount = members.filter((m) => formatMentionHandle(m).toLowerCase() === handleKey).length;
    // Use readable @Name.Handle unless two board members share the exact same name handle
    return matchesCount === 1 ? `@${handle} ` : `@${member.email} `;
  }

  function insertMention(member) {
    if (!textareaEl || !activeMentionQuery) return;
    const before = textareaEl.value.slice(0, activeMentionQuery.start);
    const after = textareaEl.value.slice(activeMentionQuery.end);
    const token = getInsertMentionToken(member);
    textareaEl.value = `${before}${token}${after}`;
    const nextPos = before.length + token.length;
    textareaEl.setSelectionRange(nextPos, nextPos);
    textareaEl.focus();
    hideMentionMenu();
  }

  function syncMentionActiveItem() {
    if (!mentionMenuEl || typeof mentionMenuEl.querySelectorAll !== 'function') return;
    const buttons = mentionMenuEl.querySelectorAll('button.mention-item');
    buttons.forEach((btn, idx) => {
      if (idx === activeMentionIndex) btn.classList.add('active');
      else btn.classList.remove('active');
    });
  }

  function updateMentionMenu() {
    if (!textareaEl || !mentionMenuEl) return;
    const cursor = textareaEl.selectionStart || 0;
    const beforeCursor = textareaEl.value.slice(0, cursor);
    const match = beforeCursor.match(/(?:^|[\s(\[{])@([A-Za-z0-9._+-]*)$/);
    if (!match) {
      hideMentionMenu();
      return;
    }
    const query = match[1] || '';
    const start = cursor - query.length - 1;
    const filtered = getFilteredMembers(query);
    activeMentionQuery = { start, end: cursor, query };
    activeMentionIndex = 0;

    mentionMenuEl.textContent = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mention-item';
      empty.textContent = 'No matching board member';
      mentionMenuEl.appendChild(empty);
      mentionMenuEl.hidden = false;
      return;
    }

    filtered.forEach((m, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const baseClass = m.isAll ? 'mention-item mention-item-all' : 'mention-item';
      btn.className = idx === activeMentionIndex ? `${baseClass} active` : baseClass;
      const n = document.createElement('span');
      n.className = 'mention-item-name';
      const handle = m.isAll ? '' : formatMentionHandle(m).toLowerCase();
      const hasDupName = Boolean(
        handle && members.filter((x) => formatMentionHandle(x).toLowerCase() === handle).length > 1
      );
      n.textContent = hasDupName ? `${m.name} (same name)` : m.name;
      const em = document.createElement('span');
      em.className = 'mention-item-email';
      em.textContent = m.email;
      btn.title = m.isAll ? m.email : `${m.name} <${m.email}>`;
      btn.appendChild(n);
      btn.appendChild(em);
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        insertMention(m);
      });
      mentionMenuEl.appendChild(btn);
    });
    mentionMenuEl.hidden = false;
  }

  function renderThreads() {
    if (!listEl) return;
    listEl.textContent = '';

    const repliesByParent = new Map();
    const roots = [];
    for (const c of comments) {
      if (c.parentId) {
        const arr = repliesByParent.get(c.parentId) || [];
        arr.push(c);
        repliesByParent.set(c.parentId, arr);
      } else {
        roots.push(c);
      }
    }

    const filteredRoots = roots.filter((r) => {
      if (activeFilter === 'open') return !r.isResolved;
      if (activeFilter === 'resolved') return r.isResolved;
      if (activeFilter === 'object' && scopedObjectId) {
        return r.objectId === scopedObjectId;
      }
      return true;
    }).sort((a, b) => {
      if (activeFilter === 'object' && a.isResolved !== b.isResolved) {
        return a.isResolved ? 1 : -1;
      }
      return b.createdAt - a.createdAt;
    });

    if (filteredRoots.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'comments-empty';
      if (activeFilter === 'resolved') {
        empty.textContent = 'No resolved threads yet.';
      } else if (activeFilter === 'object') {
        empty.textContent = canComment
          ? 'No comments on this object yet. Write the first comment below.'
          : 'No comments on this object yet.';
      } else {
        empty.textContent = 'No comments here yet. Click an object to start a thread.';
      }
      listEl.appendChild(empty);
      return;
    }

    for (const root of filteredRoots) {
      const replies = repliesByParent.get(root.id) || [];
      const pendingMention = isThreadMentionPendingForUser(root, replies, currentUserId);
      const hasAnchor = Boolean(root.objectId || (root.anchorX !== null && root.anchorY !== null));
      const card = document.createElement('article');
      card.className = 'comment-card';
      card.dataset.commentId = root.id;
      if (hasAnchor) card.classList.add('clickable');
      if (root.isResolved) card.classList.add('resolved');
      if (pendingMention) card.classList.add('mention-pending');
      if (highlightCommentId && root.id === highlightCommentId) card.classList.add('highlighted');

      if (hasAnchor) {
        card.addEventListener('mouseenter', () => {
          if (typeof onHoverAnchor === 'function') onHoverAnchor(root);
        });
        card.addEventListener('mouseleave', () => {
          if (typeof onHoverAnchor === 'function') onHoverAnchor(null);
        });
        card.addEventListener('click', (e) => {
          if (e.target && typeof e.target.closest === 'function' && e.target.closest('button, textarea, input, a')) {
            return;
          }
          highlightCommentId = root.id;
          for (const el of listEl.querySelectorAll('.comment-card.highlighted')) {
            el.classList.remove('highlighted');
          }
          card.classList.add('highlighted');
          if (typeof onJumpToAnchor === 'function') onJumpToAnchor(root);
        });
      }

      const head = document.createElement('div');
      head.className = 'comment-card-head';

      const authorRow = document.createElement('div');
      authorRow.className = 'comment-author-row';
      const avatar = document.createElement('span');
      avatar.className = 'comment-avatar';
      avatar.style.background = root.authorColor || '#2563EB';
      avatar.textContent = getInitials(root.authorName);
      const nameEl = document.createElement('span');
      nameEl.className = 'comment-author-name';
      nameEl.textContent = root.authorName || 'Collaborator';
      authorRow.appendChild(avatar);
      authorRow.appendChild(nameEl);
      if (pendingMention) {
        const mentionPill = document.createElement('span');
        mentionPill.className = 'comment-mention-alert-badge';
        mentionPill.textContent = '@ You';
        mentionPill.title = 'You were mentioned here — reply to clear this badge';
        authorRow.appendChild(mentionPill);
      }

      const timeEl = document.createElement('span');
      timeEl.className = 'comment-time';
      timeEl.textContent = formatCommentTime(root.createdAt);
      head.appendChild(authorRow);
      head.appendChild(timeEl);
      card.appendChild(head);

      if (root.objectId || (root.anchorX !== null && root.anchorY !== null)) {
        const anchorRow = document.createElement('div');
        anchorRow.className = 'comment-anchor-row';
        const anchorBtn = document.createElement('button');
        anchorBtn.type = 'button';
        anchorBtn.className = 'comment-anchor-btn';
        anchorBtn.textContent = root.objectId ? '📍 View object' : '📌 View pin';
        anchorBtn.addEventListener('click', () => {
          highlightCommentId = root.id;
          for (const el of listEl.querySelectorAll('.comment-card.highlighted')) {
            el.classList.remove('highlighted');
          }
          card.classList.add('highlighted');
          if (typeof onJumpToAnchor === 'function') onJumpToAnchor(root);
        });
        anchorRow.appendChild(anchorBtn);
        if (root.isResolved) {
          const badge = document.createElement('span');
          badge.className = 'comment-time';
          badge.textContent = root.resolvedByName ? `Resolved by ${root.resolvedByName}` : 'Resolved';
          anchorRow.appendChild(badge);
        }
        card.appendChild(anchorRow);
      }

      const bodyEl = document.createElement('div');
      bodyEl.className = 'comment-body';
      appendCommentBodyWithMentions(bodyEl, root.body, root.mentions, members);
      card.appendChild(bodyEl);

      const actions = document.createElement('div');
      actions.className = 'comment-actions';
      if (canComment) {
        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'comment-action-btn';
        replyBtn.textContent = 'Reply';
        replyBtn.addEventListener('click', () => {
          editingCommentId = null;
          activeTarget = { parentId: root.id };
          expandedThreadIds.add(root.id);
          if (submitBtnEl) submitBtnEl.textContent = 'Reply';
          updateTargetChip();
          setError('');
          renderThreads();
          if (textareaEl) textareaEl.focus();
        });
        actions.appendChild(replyBtn);

        const resolveBtn = document.createElement('button');
        resolveBtn.type = 'button';
        resolveBtn.className = 'comment-action-btn';
        resolveBtn.textContent = root.isResolved ? 'Reopen' : 'Resolve';
        resolveBtn.addEventListener('click', async () => {
          try {
            const res = await api(`/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(root.id)}/resolve`, {
              method: 'PATCH',
              body: JSON.stringify({ resolved: !root.isResolved }),
            });
            handleWsEvent({ type: 'comment:resolved', comment: res.comment });
          } catch (err) {
            if (typeof onToast === 'function') onToast(err.message || 'Could not update thread');
          }
        });
        actions.appendChild(resolveBtn);

        if (root.authorId === currentUserId || isOwner) {
          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'comment-action-btn';
          editBtn.textContent = 'Edit';
          editBtn.addEventListener('click', () => {
            editingCommentId = root.id;
            activeTarget = null;
            if (textareaEl) {
              textareaEl.value = root.body;
              textareaEl.focus();
            }
            if (submitBtnEl) submitBtnEl.textContent = 'Save';
            setError('');
            updateTargetChip();
          });
          actions.appendChild(editBtn);

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'comment-action-btn danger';
          delBtn.textContent = 'Delete';
          delBtn.addEventListener('click', async () => {
            const ok = typeof confirmDialog === 'function'
              ? await confirmDialog({ title: 'Delete comment?', message: 'This removes the thread and all its replies.', confirmText: 'Delete' })
              : true;
            if (!ok) return;
            try {
              await api(`/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(root.id)}`, { method: 'DELETE' });
              handleWsEvent({ type: 'comment:deleted', commentId: root.id });
            } catch (err) {
              if (typeof onToast === 'function') onToast(err.message || 'Could not delete comment');
            }
          });
          actions.appendChild(delBtn);
        }
      }
      if (actions.children.length > 0) card.appendChild(actions);

      const replyList = replies;
      if (replyList.length > 0) {
        const isExpanded = expandedThreadIds.has(root.id);
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'comment-replies-toggle';
        const replyWord = replyList.length === 1 ? 'reply' : 'replies';
        toggleBtn.textContent = isExpanded
          ? `▾ Hide ${replyList.length} ${replyWord}`
          : `▸ Show ${replyList.length} ${replyWord}`;
        toggleBtn.addEventListener('click', () => {
          if (expandedThreadIds.has(root.id)) expandedThreadIds.delete(root.id);
          else expandedThreadIds.add(root.id);
          renderThreads();
        });
        card.appendChild(toggleBtn);

        if (isExpanded) {
          const replyWrap = document.createElement('div');
          replyWrap.className = 'comment-replies';
          for (const r of replyList) {
            const ri = document.createElement('div');
            ri.className = 'comment-reply-item';
            const rh = document.createElement('div');
            rh.className = 'comment-card-head';
            const rn = document.createElement('span');
            rn.className = 'comment-author-name';
            rn.textContent = r.authorName || 'Collaborator';
            const rt = document.createElement('span');
            rt.className = 'comment-time';
            rt.textContent = formatCommentTime(r.createdAt);
            rh.appendChild(rn);
            rh.appendChild(rt);
            const rb = document.createElement('div');
            rb.className = 'comment-body';
            appendCommentBodyWithMentions(rb, r.body, r.mentions, members);
            ri.appendChild(rh);
            ri.appendChild(rb);
            if (canComment && (r.authorId === currentUserId || isOwner)) {
              const ra = document.createElement('div');
              ra.className = 'comment-actions';
              const editR = document.createElement('button');
              editR.type = 'button';
              editR.className = 'comment-action-btn';
              editR.textContent = 'Edit';
              editR.addEventListener('click', () => {
                editingCommentId = r.id;
                activeTarget = null;
                if (textareaEl) {
                  textareaEl.value = r.body;
                  textareaEl.focus();
                }
                if (submitBtnEl) submitBtnEl.textContent = 'Save';
                setError('');
                updateTargetChip();
              });
              ra.appendChild(editR);
              const delR = document.createElement('button');
              delR.type = 'button';
              delR.className = 'comment-action-btn danger';
              delR.textContent = 'Delete';
              delR.addEventListener('click', async () => {
                const ok = typeof confirmDialog === 'function'
                  ? await confirmDialog({ title: 'Delete reply?', message: 'This permanently removes this reply.', confirmText: 'Delete' })
                  : true;
                if (!ok) return;
                try {
                  await api(`/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(r.id)}`, { method: 'DELETE' });
                  handleWsEvent({ type: 'comment:deleted', commentId: r.id, parentId: root.id });
                } catch (err) {
                  if (typeof onToast === 'function') onToast(err.message || 'Could not delete reply');
                }
              });
              ra.appendChild(delR);
              ri.appendChild(ra);
            }
            replyWrap.appendChild(ri);
          }
          card.appendChild(replyWrap);
        }
      }

      listEl.appendChild(card);
    }
  }

  async function submitComment() {
    if (!textareaEl || !canComment) return;
    const text = textareaEl.value.trim();
    if (!text) {
      setError('Please enter a comment.');
      return;
    }
    setError('');
    if (submitBtnEl) submitBtnEl.disabled = true;
    try {
      if (editingCommentId) {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(editingCommentId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ body: text }),
        });
        handleWsEvent({ type: 'comment:updated', comment: res.comment });
        editingCommentId = null;
        if (submitBtnEl) submitBtnEl.textContent = 'Post';
      } else {
        const payload = { body: text };
        if (activeTarget?.parentId) payload.parentId = activeTarget.parentId;
        if (activeTarget?.objectId) payload.objectId = activeTarget.objectId;
        if (activeTarget?.anchorX !== null && activeTarget?.anchorX !== undefined) {
          payload.anchorX = activeTarget.anchorX;
          payload.anchorY = activeTarget.anchorY;
        }
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/comments`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        handleWsEvent({ type: 'comment:created', comment: res.comment });
        if (activeTarget?.parentId) {
          expandedThreadIds.add(activeTarget.parentId);
          activeTarget = (activeFilter === 'object' && scopedObjectId)
            ? { objectId: scopedObjectId, label: scopedObjectLabel || 'Pinned to selected object' }
            : null;
          if (submitBtnEl) submitBtnEl.textContent = 'Post';
        }
      }
      textareaEl.value = '';
      hideMentionMenu();
      updateTargetChip();
      renderThreads();
    } catch (err) {
      setError(err.message || 'Could not save comment.');
    } finally {
      if (submitBtnEl) submitBtnEl.disabled = false;
    }
  }

  function renderDrawerContent() {
    if (!backdrop) return;
    backdrop.textContent = '';
    const drawer = document.createElement('aside');
    drawer.className = 'comments-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-label', 'Board comments');

    const header = document.createElement('div');
    header.className = 'comments-header';
    const title = document.createElement('span');
    title.className = 'comments-header-title';
    title.textContent = (activeFilter === 'object' && scopedObjectId)
      ? (scopedObjectLabel ? `Comments · ${scopedObjectLabel.replace(/^Pinned to\s+/i, '')}` : 'Object comments')
      : 'Comments';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'layers-close-btn';
    closeBtn.setAttribute('aria-label', 'Close comments');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', close);
    header.appendChild(title);
    header.appendChild(closeBtn);
    drawer.appendChild(header);

    const tabs = document.createElement('div');
    tabs.className = 'comments-tabs';
    const tabDefs = [];
    if (scopedObjectId) {
      tabDefs.push({ id: 'object', label: 'This object' });
    }
    tabDefs.push(
      { id: 'open', label: 'Open' },
      { id: 'all', label: 'All' },
      { id: 'resolved', label: 'Resolved' },
    );
    for (const tabDef of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = activeFilter === tabDef.id ? 'comments-tab active' : 'comments-tab';
      btn.textContent = tabDef.label;
      btn.addEventListener('click', () => {
        activeFilter = tabDef.id;
        for (const el of tabs.querySelectorAll('.comments-tab')) el.classList.remove('active');
        btn.classList.add('active');
        title.textContent = (activeFilter === 'object' && scopedObjectId)
          ? (scopedObjectLabel ? `Comments · ${scopedObjectLabel.replace(/^Pinned to\s+/i, '')}` : 'Object comments')
          : 'Comments';
        renderThreads();
      });
      tabs.appendChild(btn);
    }
    drawer.appendChild(tabs);

    listEl = document.createElement('div');
    listEl.className = 'comments-list';
    drawer.appendChild(listEl);

    if (canComment) {
      const composer = document.createElement('form');
      composer.className = 'comments-composer';
      composer.addEventListener('submit', (e) => {
        e.preventDefault();
        submitComment();
      });

      mentionMenuEl = document.createElement('div');
      mentionMenuEl.className = 'mention-menu';
      mentionMenuEl.hidden = true;
      composer.appendChild(mentionMenuEl);

      targetChipEl = document.createElement('div');
      targetChipEl.className = 'comments-target-chip';
      targetChipEl.hidden = true;
      composer.appendChild(targetChipEl);

      textareaEl = document.createElement('textarea');
      textareaEl.className = 'comments-textarea';
      textareaEl.maxLength = 2000;
      textareaEl.placeholder = 'Write a comment… Type @ for members or @all';
      textareaEl.addEventListener('input', updateMentionMenu);
      textareaEl.addEventListener('keydown', (e) => {
        if (!mentionMenuEl.hidden && activeMentionQuery) {
          const items = getFilteredMembers(activeMentionQuery.query);
          if (e.key === 'ArrowDown' && items.length > 0) {
            e.preventDefault();
            activeMentionIndex = (activeMentionIndex + 1) % items.length;
            syncMentionActiveItem();
            return;
          }
          if (e.key === 'ArrowUp' && items.length > 0) {
            e.preventDefault();
            activeMentionIndex = (activeMentionIndex - 1 + items.length) % items.length;
            syncMentionActiveItem();
            return;
          }
          if (e.key === 'Enter' && items[activeMentionIndex]) {
            e.preventDefault();
            insertMention(items[activeMentionIndex]);
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            hideMentionMenu();
            return;
          }
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          submitComment();
        }
      });
      composer.appendChild(textareaEl);

      composerErrorEl = document.createElement('div');
      composerErrorEl.className = 'comments-error';
      composerErrorEl.hidden = true;
      composer.appendChild(composerErrorEl);

      const foot = document.createElement('div');
      foot.className = 'comments-composer-foot';
      const hint = document.createElement('span');
      hint.className = 'comments-hint';
      hint.textContent = 'Ctrl+Enter to post · @members or @all';
      submitBtnEl = document.createElement('button');
      submitBtnEl.type = 'submit';
      submitBtnEl.className = 'btn-primary';
      submitBtnEl.textContent = editingCommentId ? 'Save' : (activeTarget?.parentId ? 'Reply' : 'Post');
      foot.appendChild(hint);
      foot.appendChild(submitBtnEl);
      composer.appendChild(foot);

      drawer.appendChild(composer);
      updateTargetChip();
    } else {
      const roNote = document.createElement('div');
      roNote.className = 'comments-composer';
      const msg = document.createElement('span');
      msg.className = 'comments-hint';
      msg.textContent = 'Viewers can read all comments and @mentions. Ask the owner for Commenter access to reply.';
      roNote.appendChild(msg);
      drawer.appendChild(roNote);
    }

    backdrop.appendChild(drawer);
    renderThreads();
  }

  function open(opts = {}) {
    highlightCommentId = opts.commentId || null;
    // Keep all replies hidden by default whenever the drawer is opened
    expandedThreadIds.clear();
    if (opts.target !== undefined) {
      activeTarget = opts.target;
      if (opts.target?.objectId) {
        scopedObjectId = opts.target.objectId;
        scopedObjectLabel = opts.target.label || '';
      } else if (opts.target === null) {
        scopedObjectId = null;
        scopedObjectLabel = '';
      }
    }
    if (opts.objectId) {
      scopedObjectId = opts.objectId;
      scopedObjectLabel = opts.label || scopedObjectLabel || '';
    }
    if (opts.filter) {
      activeFilter = opts.filter;
    } else if (opts.objectId || opts.target?.objectId) {
      activeFilter = 'object';
    } else if (opts.commentId) {
      activeFilter = 'all';
    } else if (opts.target === null) {
      activeFilter = 'open';
    }
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'comments-backdrop';
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) close();
      });
      document.body.appendChild(backdrop);
    }
    renderDrawerContent();
    load();
    if (opts.focusComposer && textareaEl) textareaEl.focus();
  }

  function close() {
    hideMentionMenu();
    if (backdrop) {
      backdrop.remove();
      backdrop = null;
    }
    listEl = null;
    textareaEl = null;
    composerErrorEl = null;
    targetChipEl = null;
    mentionMenuEl = null;
    submitBtnEl = null;
    editingCommentId = null;
    scopedObjectId = null;
    scopedObjectLabel = '';
    activeTarget = null;
    expandedThreadIds.clear();
    if (typeof onHoverAnchor === 'function') onHoverAnchor(null);
    if (typeof onClose === 'function') onClose();
  }

  return {
    open,
    close,
    load,
    setRole,
    handleWsEvent,
    getOpenPinSummary,
  };
}
