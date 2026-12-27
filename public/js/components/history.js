// Version History & Snapshot Compaction slide-over drawer (M4).
// Uses safe DOM APIs only (textContent), zero innerHTML injection of user data.

function formatHistoryRelativeTime(tsMs) {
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

function formatHistoryExactTime(tsMs) {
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

function formatHistoryBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function getVersionSourceMeta(source) {
  if (source === 'auto') return { label: 'Auto', className: 'history-badge-auto' };
  if (source === 'restore') return { label: 'Backup', className: 'history-badge-restore' };
  return { label: 'Manual', className: 'history-badge-manual' };
}

function openHistoryModal({
  boardId,
  boardName = '',
  canEdit = false,
  canCompact = false,
  onRestored = null,
  onToast = () => {},
}) {
  const existing = document.querySelector('.activity-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.className = 'activity-overlay';

  const drawer = document.createElement('aside');
  drawer.className = 'activity-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-label', 'Version History');

  const header = document.createElement('div');
  header.className = 'activity-header';

  const titleWrap = document.createElement('div');
  const title = document.createElement('h3');
  title.className = 'activity-title';
  title.textContent = 'Version History';
  const subtitle = document.createElement('p');
  subtitle.className = 'activity-subtitle';
  subtitle.textContent = boardName
    ? `Restore points for "${boardName}"`
    : 'Saved snapshots & restore points';
  titleWrap.append(title, subtitle);

  const headerActions = document.createElement('div');
  headerActions.className = 'activity-header-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'btn-outline history-compact-btn';
  refreshBtn.textContent = 'Refresh';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'btn-ghost history-close-btn';
  closeBtn.textContent = '×';
  closeBtn.title = 'Close';
  closeBtn.setAttribute('aria-label', 'Close version history');

  let compactBtn = null;
  if (canCompact) {
    compactBtn = document.createElement('button');
    compactBtn.type = 'button';
    compactBtn.className = 'btn-outline history-compact-btn';
    compactBtn.textContent = 'Compact';
    compactBtn.title = 'Compact pending deltas into a snapshot';
    compactBtn.addEventListener('click', async () => {
      if (compactBtn.disabled) return;
      compactBtn.disabled = true;
      compactBtn.textContent = 'Compacting...';
      try {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/compact`, { method: 'POST' });
        const count = res?.compaction?.objectCount ?? 0;
        onToast(`Snapshot compacted (${count} objects).`);
        await loadHistory();
      } catch (err) {
        onToast(err.message || 'Could not compact snapshot.');
      } finally {
        compactBtn.disabled = false;
        compactBtn.textContent = 'Compact';
      }
    });
    headerActions.appendChild(compactBtn);
  }

  headerActions.append(refreshBtn, closeBtn);
  header.append(titleWrap, headerActions);

  const body = document.createElement('div');
  body.className = 'activity-body';

  const statsBox = document.createElement('div');
  statsBox.className = 'history-stats';
  statsBox.textContent = 'Loading persistence stats...';
  body.appendChild(statsBox);

  let labelInput = null;
  let saveBtn = null;
  if (canEdit) {
    const saveForm = document.createElement('form');
    saveForm.className = 'history-save-form';

    labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'history-label-input';
    labelInput.maxLength = 120;
    labelInput.placeholder = 'Version label (e.g. Before review)';
    labelInput.setAttribute('aria-label', 'Version label');

    saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn-primary history-save-btn';
    saveBtn.textContent = 'Save Version';

    saveForm.append(labelInput, saveBtn);
    saveForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!saveBtn || saveBtn.disabled) return;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        const label = labelInput ? labelInput.value.trim() : '';
        await api(`/api/boards/${encodeURIComponent(boardId)}/versions`, {
          method: 'POST',
          body: JSON.stringify({ label }),
        });
        if (labelInput) labelInput.value = '';
        onToast('Version saved.');
        await loadHistory();
      } catch (err) {
        onToast(err.message || 'Could not save version.');
      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Version';
        }
      }
    });
    body.appendChild(saveForm);
  }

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

  function renderStats(compaction) {
    if (!compaction) {
      statsBox.textContent = 'Snapshot info unavailable.';
      return;
    }
    const snapText = compaction.hasSnapshot
      ? `Snapshot #${compaction.snapshotSeq} (${formatHistoryBytes(compaction.snapshotBytes)})`
      : 'No compacted snapshot yet';
    const pendingText = `${compaction.pendingUpdates || 0} pending delta${compaction.pendingUpdates === 1 ? '' : 's'}`;
    statsBox.textContent = `${snapText} · ${pendingText}`;
  }

  function renderVersions(versions) {
    list.textContent = '';
    if (!versions || versions.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'activity-empty';
      empty.textContent = canEdit
        ? 'No saved versions yet. Save one above to create a restore point.'
        : 'No saved versions yet for this board.';
      list.appendChild(empty);
      return;
    }

    for (const ver of versions) {
      const row = document.createElement('div');
      row.className = 'activity-row history-row';

      const content = document.createElement('div');
      content.className = 'activity-content';

      const topLine = document.createElement('div');
      topLine.className = 'activity-top';

      const labelEl = document.createElement('span');
      labelEl.className = 'activity-who';
      labelEl.textContent = ver.label || 'Saved version';

      const badge = document.createElement('span');
      const srcMeta = getVersionSourceMeta(ver.source);
      badge.className = `history-badge ${srcMeta.className}`;
      badge.textContent = srcMeta.label;

      topLine.append(labelEl, badge);

      const metaLine = document.createElement('div');
      metaLine.className = 'activity-what history-meta';
      metaLine.textContent = `${ver.createdByName || 'System'} · ${ver.objectCount || 0} objects · ${formatHistoryBytes(ver.byteSize)}`;

      const bottomLine = document.createElement('div');
      bottomLine.className = 'history-row-footer';

      const timeEl = document.createElement('span');
      timeEl.className = 'activity-exact';
      timeEl.textContent = `${formatHistoryRelativeTime(ver.createdAt)} (${formatHistoryExactTime(ver.createdAt)})`;

      bottomLine.appendChild(timeEl);

      if (canEdit) {
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'btn-outline history-restore-btn';
        restoreBtn.textContent = 'Restore';
        restoreBtn.addEventListener('click', async () => {
          const confirmed = typeof confirmDialog === 'function'
            ? await confirmDialog({
              title: 'Restore this version?',
              message: `This will replace the current board with "${ver.label}". A safety backup of the current state will be saved automatically.`,
              confirmText: 'Restore',
              cancelText: 'Cancel',
            })
            : true;
          if (!confirmed) return;

          restoreBtn.disabled = true;
          restoreBtn.textContent = 'Restoring...';
          try {
            const res = await api(
              `/api/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(ver.id)}/restore`,
              { method: 'POST' },
            );
            onToast(`Restored "${ver.label}" (${res.objectCount} objects).`);
            if (typeof onRestored === 'function') onRestored(res);
            await loadHistory();
          } catch (err) {
            onToast(err.message || 'Could not restore version.');
          } finally {
            restoreBtn.disabled = false;
            restoreBtn.textContent = 'Restore';
          }
        });
        bottomLine.appendChild(restoreBtn);
      }

      content.append(topLine, metaLine, bottomLine);
      row.appendChild(content);
      list.appendChild(row);
    }
  }

  async function loadHistory() {
    refreshBtn.disabled = true;
    try {
      const data = await api(`/api/boards/${encodeURIComponent(boardId)}/versions`);
      renderStats(data.compaction);
      renderVersions(data.versions || []);
    } catch (err) {
      statsBox.textContent = 'Could not load version history.';
      list.textContent = '';
      const errEl = document.createElement('p');
      errEl.className = 'activity-empty';
      errEl.textContent = err.message || 'Failed to load versions.';
      list.appendChild(errEl);
    } finally {
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener('click', loadHistory);
  loadHistory();
}
