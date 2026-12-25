// Unit tests for vanilla browser modules loaded via node:vm (public/js/core/undo.js and public/js/core/api.js).
// Run via: npm run test:qa
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserScript, reportCase } from '../setup/test-setup.js';

function createSessionStorageMock() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
}

function createDocumentKeydownMock() {
  const listeners = [];
  const doc = {
    activeElement: { tagName: 'DIV', isContentEditable: false },
    addEventListener(type, fn) {
      if (type === 'keydown') listeners.push(fn);
    },
    triggerKeydown(event) {
      for (const fn of listeners) fn(event);
    },
  };
  return doc;
}

describe('Browser Undo/Redo & API Client Checks', () => {
  test('TC_CLIENT_001 | Undo and Redo actions revert and replay canvas changes accurately', async () => {
    let value = 0;
    let lastState = null;
    const ctx = loadBrowserScript('public/js/core/undo.js', { document: createDocumentKeydownMock() });
    const mgr = ctx.createUndoManager({ onChange: (s) => { lastState = s; } });

    mgr.push({
      undo: async () => { value = 0; },
      redo: async () => { value = 1; },
    });
    value = 1;
    assert.deepEqual({ ...lastState }, { canUndo: true, canRedo: false });

    await mgr.undo();
    assert.equal(value, 0);
    assert.deepEqual({ ...lastState }, { canUndo: false, canRedo: true });

    await mgr.redo();
    assert.equal(value, 1);
    assert.deepEqual({ ...lastState }, { canUndo: true, canRedo: false });
    reportCase('TC_CLIENT_001', 'undo.js', 'Push -> Undo -> Redo state transitions', `value=${value}, state=${JSON.stringify(lastState)}`);
  });

  test('TC_CLIENT_002 | Undo history keeps the configured step limit and clears old redo steps on new edits', async () => {
    const ctx = loadBrowserScript('public/js/core/undo.js', { document: createDocumentKeydownMock() });
    const mgr = ctx.createUndoManager({ maxSteps: 2 });
    const log = [];

    for (let i = 1; i <= 3; i += 1) {
      mgr.push({ undo: async () => log.push(`u${i}`), redo: async () => log.push(`r${i}`) });
    }
    await mgr.undo();
    await mgr.undo();
    await mgr.undo(); // capped at 2, so u1 should NOT run
    assert.deepEqual(log, ['u3', 'u2']);

    mgr.push({ undo: async () => log.push('u4'), redo: async () => log.push('r4') });
    await mgr.redo(); // redo stack cleared
    assert.deepEqual(log, ['u3', 'u2']);
    reportCase('TC_CLIENT_002', 'undo.js', 'maxSteps=2 cap & redo invalidation on new push', `log=${JSON.stringify(log)}`);
  });

  test('TC_CLIENT_003 | If an Undo action fails (e.g. offline), the step is safely kept so the user can retry', async () => {
    const ctx = loadBrowserScript('public/js/core/undo.js', { document: createDocumentKeydownMock() });
    let state = null;
    const mgr = ctx.createUndoManager({ onChange: (s) => { state = s; } });
    mgr.push({
      undo: async () => { throw new Error('Network offline'); },
      redo: async () => {},
    });

    await assert.rejects(() => mgr.undo(), /Network offline/);
    assert.deepEqual({ ...state }, { canUndo: true, canRedo: false });
    reportCase('TC_CLIENT_003', 'undo.js', 'Rollback action when undo throws error', `stateAfterFail=${JSON.stringify(state)}`);
  });

  test('TC_CLIENT_004 | Ctrl+Z / Ctrl+Y trigger canvas Undo/Redo but pause while typing inside text boxes', async () => {
    const doc = createDocumentKeydownMock();
    const ctx = loadBrowserScript('public/js/core/undo.js', { document: doc });
    const events = [];
    const mgr = ctx.createUndoManager();
    mgr.bindShortcuts();
    mgr.push({
      undo: async () => events.push('undo'),
      redo: async () => events.push('redo'),
    });

    // Inside textarea -> ignored
    doc.activeElement = { tagName: 'TEXTAREA', isContentEditable: false };
    let prevented = false;
    doc.triggerKeydown({ ctrlKey: true, shiftKey: false, key: 'z', preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false);
    assert.deepEqual(events, []);

    // Outside input -> Ctrl+Z triggers undo
    doc.activeElement = { tagName: 'DIV', isContentEditable: false };
    doc.triggerKeydown({ ctrlKey: true, shiftKey: false, key: 'z', preventDefault: () => { prevented = true; } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(prevented, true);
    assert.deepEqual(events, ['undo']);

    // Ctrl+Y triggers redo
    doc.triggerKeydown({ ctrlKey: true, shiftKey: false, key: 'y', preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(events, ['undo', 'redo']);
    reportCase('TC_CLIENT_004', 'undo.js', 'Keyboard shortcuts ignore inputs & trigger undo/redo', JSON.stringify(events));
  });

  test('TC_CLIENT_005 | Browser saves, reads, and clears the tab login token in sessionStorage', () => {
    const storage = createSessionStorageMock();
    const ctx = loadBrowserScript('public/js/core/api.js', { sessionStorage: storage, fetch: async () => {} });

    assert.equal(ctx.getToken(), null);
    ctx.setToken('tok_abc');
    assert.equal(ctx.getToken(), 'tok_abc');
    ctx.clearToken();
    assert.equal(ctx.getToken(), null);
    reportCase('TC_CLIENT_005', 'api.js', 'setToken / getToken / clearToken via sessionStorage', 'null -> tok_abc -> null');
  });

  test('TC_CLIENT_006 | Browser automatically sends the user login token on API requests', async () => {
    const storage = createSessionStorageMock();
    let seenHeaders = null;
    const ctx = loadBrowserScript('public/js/core/api.js', {
      sessionStorage: storage,
      fetch: async (url, opts) => {
        seenHeaders = opts.headers;
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    });
    ctx.setToken('secret_tok');
    const data = await ctx.api('/api/boards');
    assert.equal(data.ok, true);
    assert.equal(seenHeaders.Authorization, 'Bearer secret_tok');
    assert.equal(seenHeaders['Content-Type'], 'application/json');
    reportCase('TC_CLIENT_006', 'api.js', 'api() injects Bearer token and Content-Type header', JSON.stringify(seenHeaders));
  });

  test('TC_CLIENT_007 | Server error messages (like permission denied) are surfaced clearly to the UI', async () => {
    const storage = createSessionStorageMock();
    const ctx = loadBrowserScript('public/js/core/api.js', {
      sessionStorage: storage,
      fetch: async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: 'Requires editor role' }),
      }),
    });
    let caught = null;
    try {
      await ctx.api('/api/boards/b_1/objects', { method: 'POST' });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught);
    assert.equal(caught.status, 403);
    assert.equal(caught.message, 'Requires editor role');
    reportCase('TC_CLIENT_007', 'api.js', 'api() surfaces server error & status code', `status=${caught.status}, msg="${caught.message}"`);
  });

  test('TC_CLIENT_008 | Unexpected non-JSON gateway errors fall back cleanly without crashing the browser', async () => {
    const storage = createSessionStorageMock();
    const ctx = loadBrowserScript('public/js/core/api.js', {
      sessionStorage: storage,
      fetch: async () => ({
        ok: false,
        status: 502,
        json: async () => { throw new SyntaxError('Unexpected token'); },
      }),
    });
    let caught = null;
    try {
      await ctx.api('/api/health');
    } catch (err) {
      caught = err;
    }
    assert.equal(caught.status, 502);
    assert.equal(caught.message, 'Request failed (502)');
    reportCase('TC_CLIENT_008', 'api.js', 'Fallback error message when response is non-JSON', `status=${caught.status}, msg="${caught.message}"`);
  });
});
