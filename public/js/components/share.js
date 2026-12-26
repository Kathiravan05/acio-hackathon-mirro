// Reusable Share Modal controller for board collaboration (M1).
// Uses api.js and confirm.js; renders strictly with textContent/value (zero innerHTML for user data).

async function openShareModal({ boardId, boardName, onToast = () => {} }) {
  let access;
  try {
    access = await api(`/api/boards/${encodeURIComponent(boardId)}/access`);
  } catch (err) {
    onToast(err.message || 'Could not load sharing settings');
    return;
  }

  const isOwner = access.role === 'owner';
  let members = access.members || [];
  let shareLinks = access.shareLinks || [];

  const overlay = document.createElement('div');
  overlay.className = 'share-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  const card = document.createElement('div');
  card.className = 'share-card';

  // Header
  const header = document.createElement('div');
  header.className = 'share-header';
  const titleWrap = document.createElement('div');
  const title = document.createElement('h2');
  title.className = 'share-title';
  title.textContent = `Share "${boardName}"`;
  const sub = document.createElement('p');
  sub.className = 'share-subtitle';
  sub.textContent = 'Roles are enforced on the server for every board request.';
  titleWrap.append(title, sub);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'share-close';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', 'Close share dialog');
  header.append(titleWrap, closeBtn);

  // Body
  const body = document.createElement('div');
  body.className = 'share-body';

  const close = () => {
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !document.querySelector('.confirm-overlay')) {
      close();
    }
  };
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKeyDown);

  const membersList = document.createElement('div');
  membersList.className = 'share-list';
  const membersHeading = document.createElement('div');
  membersHeading.className = 'share-label';

  const linksList = document.createElement('div');
  linksList.className = 'share-list';

  function makeRoleSelect(defaultValue, extraClass = '') {
    const sel = document.createElement('select');
    sel.className = extraClass ? `share-select ${extraClass}` : 'share-select';
    for (const r of ['editor', 'commenter', 'viewer']) {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = r.charAt(0).toUpperCase() + r.slice(1);
      if (r === defaultValue) opt.selected = true;
      sel.appendChild(opt);
    }
    return sel;
  }

  function renderMembers() {
    membersHeading.textContent = `Members (${members.length})`;
    membersList.innerHTML = '';
    for (const m of members) {
      const row = document.createElement('div');
      row.className = 'share-list-row';

      const info = document.createElement('div');
      info.className = 'share-member-info';

      const avatar = document.createElement('span');
      avatar.className = 'share-avatar';
      avatar.style.backgroundColor = m.color || '#2563EB';
      avatar.textContent = String(m.name || 'U').slice(0, 2).toUpperCase();

      const text = document.createElement('div');
      text.style.minWidth = '0';
      const nameEl = document.createElement('div');
      nameEl.className = 'share-member-name';
      nameEl.textContent = m.name;
      const emailEl = document.createElement('div');
      emailEl.className = 'share-member-email';
      emailEl.textContent = m.email;
      text.append(nameEl, emailEl);
      info.append(avatar, text);

      const right = document.createElement('div');
      right.className = 'share-row-actions';

      if (isOwner && m.role !== 'owner') {
        const memberRoleSelect = makeRoleSelect(m.role, 'share-select-sm');
        memberRoleSelect.setAttribute('aria-label', `Role for ${m.name}`);
        let prevRole = m.role;
        memberRoleSelect.addEventListener('change', async () => {
          const nextRole = memberRoleSelect.value;
          memberRoleSelect.disabled = true;
          try {
            const res = await api(`/api/boards/${encodeURIComponent(boardId)}/members`, {
              method: 'POST',
              body: JSON.stringify({ email: m.email, role: nextRole }),
            });
            members = res.members || [];
            renderMembers();
            onToast(`Updated ${m.name} to ${nextRole}.`);
          } catch (err) {
            memberRoleSelect.value = prevRole;
            onToast(err.message || 'Could not update member role');
          } finally {
            memberRoleSelect.disabled = false;
          }
        });
        right.appendChild(memberRoleSelect);

        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'btn-danger-ghost';
        rmBtn.textContent = 'Remove';
        rmBtn.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: `Remove ${m.name}?`,
            message: `${m.email} will lose access to "${boardName}".`,
            confirmText: 'Remove',
          });
          if (!ok) return;
          try {
            const res = await api(
              `/api/boards/${encodeURIComponent(boardId)}/members/${encodeURIComponent(m.userId)}`,
              { method: 'DELETE' },
            );
            members = res.members || [];
            renderMembers();
            onToast(`Removed ${m.name}.`);
          } catch (err) {
            onToast(err.message || 'Could not remove member');
          }
        });
        right.appendChild(rmBtn);
      } else {
        const roleEl = document.createElement('span');
        roleEl.className = 'role-badge';
        roleEl.textContent = m.role;
        right.appendChild(roleEl);
      }

      row.append(info, right);
      membersList.appendChild(row);
    }
  }

  function renderLinks() {
    linksList.innerHTML = '';
    if (shareLinks.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'share-muted';
      empty.textContent = 'No active share links yet.';
      linksList.appendChild(empty);
      return;
    }

    for (const link of shareLinks) {
      const fullUrl = `${window.location.origin}/share/${encodeURIComponent(link.token)}`;
      const row = document.createElement('div');
      row.className = 'share-list-row';

      const info = document.createElement('div');
      info.className = 'share-link-info';
      const badge = document.createElement('span');
      badge.className = 'role-badge';
      badge.textContent = 'Link';
      const pathText = document.createElement('span');
      pathText.className = 'share-link-preview';
      pathText.textContent = `/share/${link.token.slice(0, 10)}...`;
      info.append(badge, pathText);

      const right = document.createElement('div');
      right.className = 'share-row-actions';

      const linkRoleSel = makeRoleSelect(link.role, 'share-select-sm');
      linkRoleSel.setAttribute('aria-label', 'Share link access role');
      const prevLinkRole = link.role;
      linkRoleSel.addEventListener('change', async () => {
        const nextRole = linkRoleSel.value;
        linkRoleSel.disabled = true;
        try {
          const res = await api(
            `/api/boards/${encodeURIComponent(boardId)}/share-links/${encodeURIComponent(link.token)}`,
            {
              method: 'PATCH',
              body: JSON.stringify({ role: nextRole }),
            },
          );
          shareLinks = res.shareLinks || shareLinks.map((l) => (l.token === link.token ? { ...l, role: nextRole } : l));
          renderLinks();
          onToast(`Updated invite link access to ${nextRole}.`);
        } catch (err) {
          linkRoleSel.value = prevLinkRole;
          onToast(err.message || 'Could not update share link role');
        } finally {
          linkRoleSel.disabled = false;
        }
      });

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-outline';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(fullUrl);
          copyBtn.textContent = 'Copied!';
          setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
        } catch {
          onToast(fullUrl);
        }
      });

      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'btn-danger-ghost';
      revokeBtn.textContent = 'Revoke';
      revokeBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Revoke share link?',
          message: `Anyone using this ${link.role} link will no longer be able to join.`,
          confirmText: 'Revoke Link',
        });
        if (!ok) return;
        try {
          await api(
            `/api/boards/${encodeURIComponent(boardId)}/share-links/${encodeURIComponent(link.token)}`,
            { method: 'DELETE' },
          );
          shareLinks = shareLinks.filter((l) => l.token !== link.token);
          renderLinks();
          onToast('Share link revoked.');
        } catch (err) {
          onToast(err.message || 'Could not revoke link');
        }
      });

      right.append(linkRoleSel, copyBtn, revokeBtn);
      row.append(info, right);
      linksList.appendChild(row);
    }
  }

  if (isOwner) {
    // Invite by email section
    const inviteSection = document.createElement('div');
    inviteSection.className = 'share-section';
    const inviteLabel = document.createElement('div');
    inviteLabel.className = 'share-label';
    inviteLabel.textContent = 'Invite by Email';

    const inviteForm = document.createElement('form');
    inviteForm.className = 'share-row';
    const emailInput = document.createElement('input');
    emailInput.type = 'email';
    emailInput.required = true;
    emailInput.className = 'form-input share-input';
    emailInput.placeholder = 'teammate@example.com';
    const roleSelect = makeRoleSelect('editor');
    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn-primary';
    saveBtn.textContent = 'Save';
    inviteForm.append(emailInput, roleSelect, saveBtn);

    inviteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      saveBtn.disabled = true;
      try {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/members`, {
          method: 'POST',
          body: JSON.stringify({ email: emailInput.value.trim(), role: roleSelect.value }),
        });
        members = res.members || [];
        renderMembers();
        onToast(`Updated access for ${emailInput.value.trim()}.`);
        emailInput.value = '';
      } catch (err) {
        onToast(err.message || 'Could not invite member');
      } finally {
        saveBtn.disabled = false;
      }
    });

    inviteSection.append(inviteLabel, inviteForm);

    // Shareable invite links section
    const linksSection = document.createElement('div');
    linksSection.className = 'share-section share-divider';
    const linksTop = document.createElement('div');
    linksTop.className = 'share-links-header';
    const linksLabel = document.createElement('div');
    linksLabel.className = 'share-label';
    linksLabel.textContent = 'Shareable Invite Links';
    const linksControls = document.createElement('div');
    linksControls.className = 'share-row-actions';
    const linkRoleSelect = makeRoleSelect('viewer');
    const createLinkBtn = document.createElement('button');
    createLinkBtn.type = 'button';
    createLinkBtn.className = 'btn-outline';
    createLinkBtn.textContent = '+ Create Link';

    createLinkBtn.addEventListener('click', async () => {
      createLinkBtn.disabled = true;
      try {
        const res = await api(`/api/boards/${encodeURIComponent(boardId)}/share-links`, {
          method: 'POST',
          body: JSON.stringify({ role: linkRoleSelect.value, expiresInDays: 14 }),
        });
        shareLinks = [res.shareLink, ...shareLinks];
        renderLinks();
        const url = `${window.location.origin}/share/${encodeURIComponent(res.shareLink.token)}`;
        try {
          await navigator.clipboard.writeText(url);
          onToast(`Created ${linkRoleSelect.value} link and copied it.`);
        } catch {
          onToast(`Created ${linkRoleSelect.value} link.`);
        }
      } catch (err) {
        onToast(err.message || 'Could not create share link');
      } finally {
        createLinkBtn.disabled = false;
      }
    });

    linksControls.append(linkRoleSelect, createLinkBtn);
    linksTop.append(linksLabel, linksControls);
    linksSection.append(linksTop, linksList);
    renderLinks();

    body.append(inviteSection, linksSection);
  }

  const membersSection = document.createElement('div');
  membersSection.className = `share-section${isOwner ? ' share-divider' : ''}`;
  membersSection.append(membersHeading, membersList);
  renderMembers();
  body.appendChild(membersSection);

  card.append(header, body);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
}
