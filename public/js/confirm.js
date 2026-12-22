// Reusable in-app confirmation modal.
// Prevents accidental deletes without using browser window.confirm().
function confirmDialog({
  title = 'Are you sure?',
  message = 'This action cannot be undone.',
  confirmText = 'Delete',
  cancelText = 'Cancel',
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');

    const card = document.createElement('div');
    card.className = 'confirm-card';

    const heading = document.createElement('h3');
    heading.className = 'confirm-title';
    heading.textContent = title;

    const body = document.createElement('p');
    body.className = 'confirm-message';
    body.textContent = message;

    const actions = document.createElement('div');
    actions.className = 'confirm-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn-tool';
    cancelBtn.textContent = cancelText;

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn-tool confirm-danger';
    okBtn.textContent = confirmText;

    actions.append(cancelBtn, okBtn);
    card.append(heading, body, actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const close = (result) => {
      document.removeEventListener('keydown', onKeyDown);
      overlay.remove();
      resolve(result);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') close(false);
    };

    cancelBtn.addEventListener('click', () => close(false));
    okBtn.addEventListener('click', () => close(true));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close(false);
    });
    document.addEventListener('keydown', onKeyDown);
    cancelBtn.focus();
  });
}
