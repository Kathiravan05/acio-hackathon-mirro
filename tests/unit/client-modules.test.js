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

  test('TC_CLIENT_009 | Offline inline editor closes cleanly on Done or box switch without keeping old selection', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const vm = await import('node:vm');
    const { ROOT_DIR } = await import('../setup/test-setup.js');

    const els = new Map();
    const winListeners = {};
    const docListeners = {};
    let sandbox;
    const makeEl = (id, tag = 'div') => {
      const listeners = {};
      return {
        id,
        tagName: tag.toUpperCase(),
        hidden: ['inlineEditor', 'selectionBar', 'layersPanel', 'stackPopover', 'bgPopover', 'accessDenied'].includes(id),
        value: '',
        textContent: '',
        innerHTML: '',
        dataset: {},
        style: {},
        disabled: false,
        readOnly: false,
        title: '',
        options: [],
        children: [],
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          toggle(c, f) { if (f === undefined) f = !this._set.has(c); f ? this._set.add(c) : this._set.delete(c); },
          contains(c) { return this._set.has(c); },
        },
        appendChild(ch) { this.children.push(ch); if (tag === 'select') this.options.push(ch); },
        querySelectorAll() { return []; },
        contains() { return false; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 800 }; },
        setAttribute() {},
        setPointerCapture() {},
        getContext() {
          return {
            setTransform() {}, clearRect() {}, fillRect() {}, save() {}, restore() {}, translate() {}, scale() {},
            rotate() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {}, fill() {},
            stroke() {}, rect() {}, clip() {}, arc() {}, ellipse() {}, fillText() {}, strokeRect() {}, setLineDash() {},
            measureText(t) { return { width: (t || '').length * 8 }; },
          };
        },
        addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
        dispatch(ev, e = {}) {
          let prevented = false;
          for (const fn of listeners[ev] || []) {
            fn({ preventDefault() { prevented = true; }, stopPropagation() {}, button: 0, pointerId: 1, ...e });
          }
          return prevented;
        },
        focus() { sandbox.document.activeElement = this; },
        select() {},
        blur() { sandbox.document.activeElement = null; this.dispatch('blur'); },
      };
    };
    const getEl = (id, tag) => {
      if (!els.has(id)) els.set(id, makeEl(id, tag));
      return els.get(id);
    };
    ['fontSizeSelect', 'fontFamilySelect'].forEach((id) => getEl(id, 'select'));
    getEl('inlineEditor', 'textarea');
    ['boardTitleInput', 'fillColorPicker', 'textColorPicker', 'bgColorPicker'].forEach((id) => getEl(id, 'input'));

    sandbox = vm.createContext({
      console,
      TextEncoder,
      TextDecoder,
      crypto: globalThis.crypto,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: (fn) => setTimeout(fn, 0),
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      atob: (b) => Buffer.from(b, 'base64').toString('binary'),
      encodeURIComponent,
      decodeURIComponent,
      navigator: { onLine: true },
      sessionStorage: { getItem: () => 'tok', setItem() {}, removeItem() {} },
      location: { pathname: '/board/b1', protocol: 'http:', host: 'localhost:3000', search: '' },
      history: { replaceState() {} },
      document: {
        title: '',
        body: { classList: { add() {}, remove() {} } },
        activeElement: null,
        getElementById: (id) => getEl(id),
        createElement: (tag) => makeEl('dyn', tag),
        querySelector: () => makeEl('q'),
        addEventListener: (ev, fn) => { (docListeners[ev] = docListeners[ev] || []).push(fn); },
        dispatch: (ev, e = {}) => { (docListeners[ev] || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {}, ...e })); },
      },
      fetch: async (url) => {
        const mk = (obj) => vm.runInContext(`({ ok: true, status: 200, json: async () => (${JSON.stringify(obj)}) })`, sandbox);
        if (url === '/api/auth/me') return mk({ boards: [{ id: 'b1', name: 'Test', role: 'owner', bgColor: '#F8FAFC' }] });
        if (url.includes('/objects')) {
          return mk({
            objects: [
              { id: 'box1', type: 'sticky', x: 100, y: 100, w: 200, h: 150, text: 'Box 1', color: '#FEF08A', zIndex: 0 },
              { id: 'box2', type: 'rect', x: 400, y: 100, w: 200, h: 150, text: 'Box 2', color: '#BFDBFE', zIndex: 1 },
            ],
          });
        }
        return mk({});
      },
      WebSocket: class FakeWS { constructor() { this.readyState = 1; } send() {} close() {} },
    });
    sandbox.window = sandbox;
    sandbox.window.location = sandbox.location;
    sandbox.window.history = sandbox.history;
    sandbox.window.addEventListener = (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); };
    sandbox.window.removeEventListener = () => {};

    const scripts = [
      'public/js/core/api.js', 'public/js/components/confirm.js', 'public/js/core/undo.js',
      'public/js/components/share.js', 'public/js/components/logs.js', 'public/js/vendor/yjs.min.js',
      'public/js/board/state.js', 'public/js/board/geometry.js', 'public/js/board/renderer.js',
      'public/js/board/hit-testing.js', 'public/js/board/realtime-sync.js', 'public/js/board/presence.js',
      'public/js/board/api-sync.js', 'public/js/board/layers-stack.js', 'public/js/board/editor.js',
      'public/js/board/interactions.js', 'public/js/board/init.js',
    ];
    for (const rel of scripts) {
      vm.runInContext(fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8'), sandbox, { filename: rel });
    }
    await new Promise((r) => setTimeout(r, 40));

    sandbox.navigator.onLine = false;
    (winListeners.offline || []).forEach((fn) => fn());

    const canvas = getEl('boardCanvas');
    const editor = getEl('inlineEditor');
    const selBar = getEl('selectionBar');
    const selLbl = getEl('selectionLabel');
    const editBtn = getEl('editSelectedBtn');
    const closeBtn = getEl('closeSelectionBtn');
    const p1 = vm.runInContext('worldToScreen(200, 175)', sandbox);
    const p2 = vm.runInContext('worldToScreen(500, 175)', sandbox);

    canvas.dispatch('pointerdown', { clientX: p1.x, clientY: p1.y });
    canvas.dispatch('pointerup', { clientX: p1.x, clientY: p1.y });
    editBtn.dispatch('click');
    assert.equal(vm.runInContext('editingId', sandbox), 'box1');
    assert.equal(editor.hidden, false);
    assert.equal(editBtn.textContent, 'Done');

    editor.value = 'Done offline';
    const prevented = editBtn.dispatch('mousedown');
    assert.equal(prevented, true);
    editBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(vm.runInContext('editingId', sandbox), null);
    assert.equal(editor.hidden, true);
    assert.equal(editBtn.textContent, 'Edit');
    assert.equal(vm.runInContext('findObj("box1").text', sandbox), 'Done offline');

    closeBtn.dispatch('click');
    assert.equal(selBar.hidden, true);
    assert.deepEqual(Array.from(vm.runInContext('selectedIds', sandbox)), []);

    canvas.dispatch('pointerdown', { clientX: p1.x, clientY: p1.y });
    canvas.dispatch('pointerup', { clientX: p1.x, clientY: p1.y });
    editBtn.dispatch('click');
    editor.value = 'Switched offline';
    canvas.dispatch('pointerdown', { clientX: p2.x, clientY: p2.y });
    canvas.dispatch('pointerup', { clientX: p2.x, clientY: p2.y });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(vm.runInContext('editingId', sandbox), null);
    assert.equal(editor.hidden, true);
    assert.equal(selBar.hidden, false);
    assert.equal(selLbl.textContent, 'Rectangle');
    assert.deepEqual(Array.from(vm.runInContext('selectedIds', sandbox)), ['box2']);
    assert.equal(vm.runInContext('findObj("box1").text', sandbox), 'Switched offline');

    vm.runInContext('realtimeSync.destroy()', sandbox);
    reportCase('TC_CLIENT_009', 'editor.js/init.js', 'Offline inline editor Done toggle, toolbar close, and box switching', 'Done->closed, x->hidden, switch->box2');
  });
});
