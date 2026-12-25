// Reusable per-board Undo / Redo history manager (capped at 50 steps to save RAM).
function createUndoManager({ maxSteps = 50, onChange = () => {} } = {}) {
  const undoStack = [];
  const redoStack = [];
  let busy = false;

  const notify = () => {
    onChange({
      canUndo: undoStack.length > 0 && !busy,
      canRedo: redoStack.length > 0 && !busy,
    });
  };

  function push(action) {
    undoStack.push(action);
    if (undoStack.length > maxSteps) undoStack.shift();
    redoStack.length = 0;
    notify();
  }

  async function undo() {
    if (busy || undoStack.length === 0) return;
    busy = true;
    notify();
    const action = undoStack.pop();
    try {
      await action.undo();
      redoStack.push(action);
    } catch (err) {
      undoStack.push(action);
      throw err;
    } finally {
      busy = false;
      notify();
    }
  }

  async function redo() {
    if (busy || redoStack.length === 0) return;
    busy = true;
    notify();
    const action = redoStack.pop();
    try {
      await action.redo();
      undoStack.push(action);
    } catch (err) {
      redoStack.push(action);
      throw err;
    } finally {
      busy = false;
      notify();
    }
  }

  function bindShortcuts(onError = () => {}) {
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) {
        return; // Let browser undo typed text inside inputs/textareas
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo().catch(onError);
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        redo().catch(onError);
      }
    });
  }

  return { push, undo, redo, bindShortcuts, notify };
}
