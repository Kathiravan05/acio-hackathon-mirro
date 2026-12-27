/**
 * Phase 6 — M4 Real Server-Restart Persistence, Interrupted Recovery & 2,000-Object Benchmark.
 *
 * Spawns genuine `node server.js` child processes backed by real MySQL (ZERO mocks):
 *   1. True process restart: create objects + CRDT WS edits + manual version -> SIGTERM ->
 *      spawn brand-new `node server.js` -> verify objects, version history, snapshot compaction & restore.
 *   2. Interrupted persistence recovery: corrupt/incomplete board_snapshots row falls back cleanly
 *      to normalized `board_objects` rows in MySQL without losing any saved work.
 *   3. 2,000-object benchmark: seed 2,000 objects across all types, measure API response time,
 *      initial cold Yjs snapshot hydration, deserialization time, and heap memory delta (<2000ms target).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import * as Y from 'yjs';
import { WebSocket } from 'ws';
import {
  ROOT_DIR,
  connectTestDatabase,
  getTestDbConfig,
  ensureTestSchema,
  requireLiveDb,
  cleanupTestUsersAndBoards,
} from '../setup/test-db.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
const createdBoardIds = [];
const createdUserIds = [];

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return res.json();
    } catch {
      // retry until healthy
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server did not start at ${baseUrl} within ${timeoutMs}ms`);
}

async function spawnServer(port) {
  const cfg = getTestDbConfig();
  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'server.js')], {
    cwd: ROOT_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      DB_HOST: cfg.host,
      DB_PORT: String(cfg.port),
      DB_USER: cfg.user,
      DB_PASSWORD: cfg.password,
      DB_NAME: cfg.database,
      ENABLE_EVAL_HOOKS: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;
  await waitForHealth(baseUrl);
  return {
    baseUrl,
    wsBaseUrl,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function apiJson(baseUrl, method, route, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

function sendCrdtObjectViaWs(wsBaseUrl, boardId, token, obj) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}/ws/boards/${encodeURIComponent(boardId)}?token=${encodeURIComponent(token)}`);
    const doc = new Y.Doc();
    let sent = false;

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'yjs:sync' && !sent) {
        sent = true;
        if (msg.state) {
          Y.applyUpdate(doc, new Uint8Array(Buffer.from(msg.state, 'base64')));
        }
        let delta = null;
        doc.once('update', (u) => {
          delta = u;
        });
        doc.transact(() => {
          const m = new Y.Map();
          for (const [k, v] of Object.entries(obj)) m.set(k, v);
          doc.getMap('objects').set(obj.id, m);
        });
        ws.send(JSON.stringify({
          type: 'yjs:update',
          update: Buffer.from(delta).toString('base64'),
          clientSeq: 1,
        }));
      } else if (msg.type === 'yjs:ack') {
        ws.close();
        doc.destroy();
        resolve();
      } else if (msg.type === 'ws:error') {
        ws.close();
        doc.destroy();
        reject(new Error(msg.error || 'WS error'));
      }
    });
    ws.on('error', reject);
    setTimeout(() => {
      ws.terminate();
      doc.destroy();
      reject(new Error('Timed out waiting for yjs:ack'));
    }, 5000);
  });
}

async function trackBoardUsers(boardId) {
  createdBoardIds.push(boardId);
  const [rows] = await db.pool.execute('SELECT user_id FROM board_members WHERE board_id = ?', [boardId]);
  for (const r of rows) createdUserIds.push(r.user_id);
}

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    await ensureTestSchema(db.pool);
  }
});

after(async () => {
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, {
      boardIds: [...new Set(createdBoardIds)],
      userIds: [...new Set(createdUserIds)],
    }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
});

describe('Phase 6 — M4 True Server-Restart Persistence & 2,000-Object Benchmark', () => {
  test('TC_M4_RESTART_001 | Data written via REST + WS survives real child server.js restart, compaction, and restore', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const port = await findFreePort();
    let srv = await spawnServer(port);
    let boardId;
    let ownerToken;
    let versionId;

    try {
      const { data: session } = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      boardId = session.board_id;
      ownerToken = session.owner_token;
      await trackBoardUsers(boardId);

      // Write one object via REST and one via live Yjs WebSocket
      const restObj = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/objects`, {
        token: ownerToken,
        body: { type: 'sticky', x: 80, y: 90, w: 220, h: 180, text: 'REST Before Restart' },
      });
      assert.equal(restObj.status, 201);

      await sendCrdtObjectViaWs(srv.wsBaseUrl, boardId, session.editor_token, {
        id: `ws_surv_${Date.now()}`,
        boardId,
        type: 'rect',
        x: 340,
        y: 120,
        w: 200,
        h: 140,
        text: 'WS Before Restart',
        color: '#BFDBFE',
      });

      // Wait briefly for debounced flush & save version checkpoint + compact
      await new Promise((r) => setTimeout(r, 450));
      const verRes = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/versions`, {
        token: ownerToken,
        body: { label: 'Pre-restart checkpoint' },
      });
      assert.equal(verRes.status, 201);
      versionId = verRes.data.version.id;

      const compactRes = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/compact`, {
        token: ownerToken,
      });
      assert.equal(compactRes.status, 200);

      // Mutate board AFTER checkpoint (will be undone by restore after restart)
      await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/objects`, {
        token: ownerToken,
        body: { type: 'ellipse', x: 600, y: 200, text: 'Post-checkpoint item' },
      });
      await new Promise((r) => setTimeout(r, 250));
    } finally {
      await srv.stop();
    }

    // Spawn a brand-new server.js process against the same real MySQL DB
    const port2 = await findFreePort();
    srv = await spawnServer(port2);
    try {
      const afterRestart = await apiJson(srv.baseUrl, 'GET', `/api/boards/${boardId}/objects`, {
        token: ownerToken,
      });
      assert.equal(afterRestart.status, 200);
      assert.equal(afterRestart.data.objects.length, 3, 'All 3 objects must survive real process restart');
      assert.ok(afterRestart.data.objects.some((o) => o.text === 'REST Before Restart'));
      assert.ok(afterRestart.data.objects.some((o) => o.text === 'WS Before Restart'));
      assert.ok(afterRestart.data.objects.some((o) => o.text === 'Post-checkpoint item'));

      // Restore pre-restart checkpoint and verify count returns to 2
      const restoreRes = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/versions/${versionId}/restore`, {
        token: ownerToken,
      });
      assert.equal(restoreRes.status, 200);
      const afterRestore = await apiJson(srv.baseUrl, 'GET', `/api/boards/${boardId}/objects`, {
        token: ownerToken,
      });
      assert.equal(afterRestore.data.objects.length, 2);
      assert.equal(afterRestore.data.objects.some((o) => o.text === 'Post-checkpoint item'), false);
    } finally {
      await srv.stop();
    }
  });

  test('TC_M4_RESTART_002 | Interrupted/corrupt snapshot recovers seamlessly from normalized board_objects rows', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const port = await findFreePort();
    const srv = await spawnServer(port);
    try {
      const { data: session } = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      const boardId = session.board_id;
      await trackBoardUsers(boardId);

      const created = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/objects`, {
        token: session.owner_token,
        body: { type: 'sticky', x: 50, y: 50, text: 'Fallback Survivor' },
      });
      assert.equal(created.status, 201);

      // Simulate an interrupted/corrupted snapshot write in MySQL
      await db.pool.query(
        `INSERT INTO board_snapshots (board_id, seq_num, state_blob, object_count, byte_size, updated_at)
         VALUES (?, 99, ?, 1, 6, ?)
         ON DUPLICATE KEY UPDATE state_blob = VALUES(state_blob), seq_num = VALUES(seq_num)`,
        [boardId, Buffer.from('BROKEN'), Date.now()],
      );

      // Trigger a fresh WS sync room load (new child server ensures clean RAM)
      const port2 = await findFreePort();
      const srv2 = await spawnServer(port2);
      try {
        const wsSynced = await new Promise((resolve, reject) => {
          const ws = new WebSocket(`${srv2.wsBaseUrl}/ws/boards/${boardId}?token=${encodeURIComponent(session.viewer_token)}`);
          ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString('utf8'));
            if (msg.type === 'yjs:sync') {
              const doc = new Y.Doc();
              Y.applyUpdate(doc, new Uint8Array(Buffer.from(msg.state, 'base64')));
              const texts = [...doc.getMap('objects').values()].map((m) => m.get('text'));
              doc.destroy();
              ws.close();
              resolve(texts);
            }
          });
          ws.on('error', reject);
        });
        assert.ok(wsSynced.includes('Fallback Survivor'), 'Server must fall back to board_objects when snapshot is corrupt');
      } finally {
        await srv2.stop();
      }
    } finally {
      await srv.stop();
    }
  });

  test('TC_M4_BENCH_2000 | 2,000-object benchmark measures API latency, snapshot hydration, deserialization, and heap delta (<2000ms)', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const port = await findFreePort();
    const srv = await spawnServer(port);
    try {
      const { data: session } = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      const boardId = session.board_id;
      await trackBoardUsers(boardId);

      // Seed 2,000 objects using 4 multi-row bulk INSERTs (Note: /objects/batch only UPDATEs existing rows)
      const types = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'];
      const seedStart = performance.now();
      for (let b = 0; b < 4; b += 1) {
        const placeholders = [];
        const params = [];
        for (let j = 0; j < 500; j += 1) {
          const idx = b * 500 + j;
          const type = types[idx % types.length];
          placeholders.push('(?, ?, ?, ?, ?, ?, ?, ?, ?)');
          params.push(
            `b2k_${idx}`,
            boardId,
            type,
            (idx % 50) * 260,
            Math.floor(idx / 50) * 200,
            type === 'connector' ? 160 : 220,
            type === 'connector' ? 0 : 150,
            `Item ${idx}`,
            '#FEF08A',
          );
        }
        await db.pool.query(
          `INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color) VALUES ${placeholders.join(', ')}`,
          params,
        );
      }
      const seedMs = performance.now() - seedStart;

      // Compact snapshot so cold-load uses M4 fast path
      const compactStart = performance.now();
      const compactRes = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/compact`, {
        token: session.owner_token,
      });
      assert.equal(compactRes.status, 200);
      const compactMs = performance.now() - compactStart;

      // Measure REST GET /objects latency
      const apiStart = performance.now();
      const getRes = await apiJson(srv.baseUrl, 'GET', `/api/boards/${boardId}/objects`, {
        token: session.viewer_token,
      });
      const apiLoadMs = performance.now() - apiStart;
      assert.equal(getRes.status, 200);
      assert.equal(getRes.data.objects.length, 2000);

      // Measure cold WS Yjs snapshot hydration + deserialization + memory delta
      const heapBeforeMb = process.memoryUsage().heapUsed / (1024 * 1024);
      const wsLoadStart = performance.now();
      const { objectCount, deserMs, payloadBytes } = await new Promise((resolve, reject) => {
        const ws = new WebSocket(`${srv.wsBaseUrl}/ws/boards/${boardId}?token=${encodeURIComponent(session.viewer_token)}`);
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8'));
          if (msg.type === 'yjs:sync') {
            const dStart = performance.now();
            const doc = new Y.Doc();
            const bytes = Buffer.from(msg.state, 'base64');
            Y.applyUpdate(doc, new Uint8Array(bytes));
            const count = doc.getMap('objects').size;
            const dMs = performance.now() - dStart;
            doc.destroy();
            ws.close();
            resolve({ objectCount: count, deserMs: dMs, payloadBytes: bytes.length });
          }
        });
        ws.on('error', reject);
      });
      const wsLoadMs = performance.now() - wsLoadStart;
      const heapAfterMb = process.memoryUsage().heapUsed / (1024 * 1024);

      assert.equal(objectCount, 2000);
      t.diagnostic(
        `2K BENCHMARK | seed=${seedMs.toFixed(1)}ms | compact=${compactMs.toFixed(1)}ms | apiGet=${apiLoadMs.toFixed(1)}ms | wsColdLoad=${wsLoadMs.toFixed(1)}ms | yjsDeser=${deserMs.toFixed(1)}ms | bytes=${payloadBytes} | heapDelta=${(heapAfterMb - heapBeforeMb).toFixed(2)}MB`,
      );
      assert.ok(apiLoadMs < 2000, `2,000-object API GET took ${apiLoadMs.toFixed(1)}ms (>2000ms target)`);
      assert.ok(wsLoadMs < 2000, `2,000-object WS cold load took ${wsLoadMs.toFixed(1)}ms (>2000ms target)`);
    } finally {
      await srv.stop();
    }
  });
});
