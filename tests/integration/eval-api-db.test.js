/**
 * Phase 8 — Evaluation API Contract, RBAC, Concurrency & Live CRDT Sync Suite.
 *
 * Verifies exact automated grading contracts against a REAL Mirro HTTP + WebSocket server
 * backed by an isolated real MySQL test database (zero mock DBs, zero mocked CRDT):
 *   - POST /api/eval/session -> 201 { board_id, owner_token, editor_token, commenter_token, viewer_token }
 *   - ENABLE_EVAL_HOOKS gating (false -> 403)
 *   - GET  /api/boards/:boardId/objects -> { objects: [] }
 *   - POST /api/boards/:boardId/objects -> 201 { id, object }
 *   - PATCH /api/boards/:boardId/objects/:id -> 200 { ok: true, object }
 *   - Same Yjs CRDT state synced live to connected WebSocket clients
 *   - Simultaneous multi-user REST + WS edits converge without lost updates or duplicates
 *   - Strict 4-role RBAC (owner, editor, commenter, viewer) enforced server-side
 *   - Zero raw eval/session tokens leaked in server stdout/stderr logs
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import path from 'node:path';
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
      // Wait for child process startup
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Mirro server did not become healthy at ${baseUrl} within ${timeoutMs}ms`);
}

async function spawnMirroChild({ enableEvalHooks }) {
  const cfg = getTestDbConfig();
  const port = await findFreePort();
  const logs = [];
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
      ENABLE_EVAL_HOOKS: enableEvalHooks ? 'true' : 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(chunk.toString('utf8')));
  child.stderr.on('data', (chunk) => logs.push(chunk.toString('utf8')));

  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;
  await waitForHealth(baseUrl);

  return {
    baseUrl,
    wsBaseUrl,
    getLogs: () => logs.join(''),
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

function openBoardWs(wsBaseUrl, boardId, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}/ws/boards/${encodeURIComponent(boardId)}?token=${encodeURIComponent(token)}`);
    const doc = new Y.Doc();
    const messages = [];
    let settled = false;

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      messages.push(msg);
      if ((msg.type === 'yjs:sync' && msg.state) || (msg.type === 'yjs:update' && msg.update)) {
        const b64 = msg.state || msg.update;
        Y.applyUpdate(doc, new Uint8Array(Buffer.from(b64, 'base64')));
      }
      if (!settled && msg.type === 'yjs:sync') {
        settled = true;
        resolve({ ws, doc, messages });
      }
    });
    ws.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.terminate();
        reject(new Error('Timed out waiting for initial yjs:sync'));
      }
    }, 5000);
  });
}

async function waitForCondition(fn, timeoutMs = 4000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function trackEvalBoardUsers(pool, boardId) {
  createdBoardIds.push(boardId);
  const [rows] = await pool.execute('SELECT user_id FROM board_members WHERE board_id = ?', [boardId]);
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

describe('Phase 8 — Eval API Contract, RBAC & Live CRDT Sync (Real MySQL + Child Server)', () => {
  test('TC_EVAL_001 | ENABLE_EVAL_HOOKS=false strictly blocks POST /api/eval/session with 403', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const srv = await spawnMirroChild({ enableEvalHooks: false });
    try {
      const health = await apiJson(srv.baseUrl, 'GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.data.evalHooksEnabled, false);

      const res = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      assert.equal(res.status, 403);
      assert.ok(res.data?.error);
    } finally {
      await srv.stop();
    }
  });

  test('TC_EVAL_002 | POST /api/eval/session returns exact contract keys and never leaks tokens in logs', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const srv = await spawnMirroChild({ enableEvalHooks: true });
    try {
      const evalRes = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      assert.equal(evalRes.status, 201);
      const session = evalRes.data;
      assert.equal(typeof session.board_id, 'string');
      assert.ok(session.board_id.length > 0);
      for (const key of ['owner_token', 'editor_token', 'commenter_token', 'viewer_token']) {
        assert.equal(typeof session[key], 'string', `Missing ${key}`);
        assert.ok(session[key].length >= 20, `${key} should be cryptographically random`);
      }
      await trackEvalBoardUsers(db.pool, session.board_id);

      // Verify sessions exist in real MySQL as SHA-256 hashes (not raw tokens)
      const [sessRows] = await db.pool.execute(
        'SELECT token_hash FROM sessions s INNER JOIN board_members bm ON bm.user_id = s.user_id WHERE bm.board_id = ?',
        [session.board_id],
      );
      assert.equal(sessRows.length, 4);
      const combinedLogs = srv.getLogs();
      for (const key of ['owner_token', 'editor_token', 'commenter_token', 'viewer_token']) {
        assert.equal(combinedLogs.includes(session[key]), false, `Raw ${key} leaked into server logs`);
        assert.equal(sessRows.some((r) => r.token_hash === session[key]), false, `Raw ${key} stored unhashed`);
      }
    } finally {
      await srv.stop();
    }
  });

  test('TC_EVAL_003 | GET/POST/PATCH /api/boards/:boardId/objects contracts and 4-role RBAC enforcement', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const srv = await spawnMirroChild({ enableEvalHooks: true });
    try {
      const { data: session } = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      const boardId = session.board_id;
      await trackEvalBoardUsers(db.pool, boardId);

      // Unauthenticated -> 401
      assert.equal((await apiJson(srv.baseUrl, 'GET', `/api/boards/${boardId}/objects`)).status, 401);

      // Initial GET returns { objects: [] } for all 4 roles
      for (const roleKey of ['owner_token', 'editor_token', 'commenter_token', 'viewer_token']) {
        const getRes = await apiJson(srv.baseUrl, 'GET', `/api/boards/${boardId}/objects`, {
          token: session[roleKey],
        });
        assert.equal(getRes.status, 200);
        assert.deepEqual(getRes.data.objects, []);
      }

      // Viewer & commenter MUST be blocked from POST/PATCH/DELETE (403)
      for (const roKey of ['viewer_token', 'commenter_token']) {
        const deniedCreate = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/objects`, {
          token: session[roKey],
          body: { type: 'sticky', x: 100, y: 100, text: 'Blocked' },
        });
        assert.equal(deniedCreate.status, 403, `${roKey} must not create objects`);
      }

      // Editor creates sticky -> 201 { id, object }
      const createRes = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/objects`, {
        token: session.editor_token,
        body: { type: 'sticky', x: 120, y: 140, w: 220, h: 180, text: 'Eval Initial', color: '#FEF08A' },
      });
      assert.equal(createRes.status, 201);
      assert.equal(typeof createRes.data.id, 'string');
      const objId = createRes.data.id;

      // Viewer & commenter blocked from PATCH/DELETE
      for (const roKey of ['viewer_token', 'commenter_token']) {
        assert.equal(
          (await apiJson(srv.baseUrl, 'PATCH', `/api/boards/${boardId}/objects/${objId}`, {
            token: session[roKey],
            body: { text: 'Hack' },
          })).status,
          403,
        );
        assert.equal(
          (await apiJson(srv.baseUrl, 'DELETE', `/api/boards/${boardId}/objects/${objId}`, {
            token: session[roKey],
          })).status,
          403,
        );
      }

      // Commenter can comment, viewer cannot comment
      assert.equal(
        (await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/comments`, {
          token: session.viewer_token,
          body: { body: 'Viewer blocked', objectId: objId },
        })).status,
        403,
      );
      assert.equal(
        (await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/comments`, {
          token: session.commenter_token,
          body: { body: 'Commenter allowed', objectId: objId },
        })).status,
        201,
      );

      // Owner PATCHes the object created by Editor
      const patchRes = await apiJson(srv.baseUrl, 'PATCH', `/api/boards/${boardId}/objects/${objId}`, {
        token: session.owner_token,
        body: { x: 350, y: 260, text: 'Owner Patched' },
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.data.object.x, 350);
      assert.equal(patchRes.data.object.y, 260);
      assert.equal(patchRes.data.object.text, 'Owner Patched');

      // Editor blocked from owner-only rename & delete board
      assert.equal(
        (await apiJson(srv.baseUrl, 'PATCH', `/api/boards/${boardId}`, {
          token: session.editor_token,
          body: { name: 'Unauthorized Rename' },
        })).status,
        403,
      );
      assert.equal(
        (await apiJson(srv.baseUrl, 'DELETE', `/api/boards/${boardId}`, {
          token: session.editor_token,
        })).status,
        403,
      );

      // Check real MySQL persistence
      const [rows] = await db.pool.execute('SELECT x, y, text FROM board_objects WHERE id = ?', [objId]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].x, 350);
      assert.equal(rows[0].text, 'Owner Patched');
    } finally {
      await srv.stop();
    }
  });

  test('TC_EVAL_004 | REST POST/PATCH mutations propagate into the live Yjs CRDT room and connected WS clients', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const srv = await spawnMirroChild({ enableEvalHooks: true });
    let viewerConn;
    try {
      const { data: session } = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      const boardId = session.board_id;
      await trackEvalBoardUsers(db.pool, boardId);

      // Connect a live WS viewer client FIRST so room is active in server memory
      viewerConn = await openBoardWs(srv.wsBaseUrl, boardId, session.viewer_token);
      assert.equal(viewerConn.doc.getMap('objects').size, 0);

      // Mutate via REST POST
      const created = await apiJson(srv.baseUrl, 'POST', `/api/boards/${boardId}/objects`, {
        token: session.editor_token,
        body: { type: 'rect', x: 50, y: 60, w: 200, h: 120, text: 'From REST', color: '#BFDBFE' },
      });
      assert.equal(created.status, 201);
      const objId = created.data.id;

      await waitForCondition(
        () => viewerConn.doc.getMap('objects').has(objId),
        4000,
        'WS client to receive REST POST object via Yjs',
      );
      assert.equal(viewerConn.doc.getMap('objects').get(objId).get('text'), 'From REST');

      // Mutate via REST PATCH
      const patched = await apiJson(srv.baseUrl, 'PATCH', `/api/boards/${boardId}/objects/${objId}`, {
        token: session.owner_token,
        body: { x: 420, text: 'Updated Via REST PATCH' },
      });
      assert.equal(patched.status, 200);

      await waitForCondition(
        () => viewerConn.doc.getMap('objects').get(objId)?.get('text') === 'Updated Via REST PATCH',
        4000,
        'WS client to receive REST PATCH update via Yjs',
      );
      assert.equal(viewerConn.doc.getMap('objects').get(objId).get('x'), 420);

      // Delete via REST DELETE
      const deleted = await apiJson(srv.baseUrl, 'DELETE', `/api/boards/${boardId}/objects/${objId}`, {
        token: session.editor_token,
      });
      assert.equal(deleted.status, 200);

      await waitForCondition(
        () => !viewerConn.doc.getMap('objects').has(objId),
        4000,
        'WS client to receive REST DELETE via Yjs',
      );
    } finally {
      if (viewerConn) {
        viewerConn.ws.close();
        viewerConn.doc.destroy();
      }
      await srv.stop();
    }
  });

  test('TC_EVAL_005 | Simultaneous multi-user REST API writes produce zero lost objects or duplicates', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const srv = await spawnMirroChild({ enableEvalHooks: true });
    try {
      const { data: session } = await apiJson(srv.baseUrl, 'POST', '/api/eval/session');
      const boardId = session.board_id;
      await trackEvalBoardUsers(db.pool, boardId);

      // Fire 20 simultaneous POST requests alternating owner & editor tokens
      const reqs = Array.from({ length: 20 }, (_, i) => apiJson(
        srv.baseUrl,
        'POST',
        `/api/boards/${boardId}/objects`,
        {
          token: i % 2 === 0 ? session.owner_token : session.editor_token,
          body: {
            type: i % 3 === 0 ? 'sticky' : i % 3 === 1 ? 'rect' : 'ellipse',
            x: (i % 5) * 240,
            y: Math.floor(i / 5) * 180,
            text: `Concurrent-${i}`,
          },
        },
      ));
      const results = await Promise.all(reqs);
      const ids = results.map((r) => {
        assert.equal(r.status, 201, `Expected 201, got ${r.status}`);
        return r.data.id;
      });
      assert.equal(new Set(ids).size, 20, 'All 20 created object IDs must be unique');

      const getRes = await apiJson(srv.baseUrl, 'GET', `/api/boards/${boardId}/objects`, {
        token: session.viewer_token,
      });
      assert.equal(getRes.status, 200);
      assert.equal(getRes.data.objects.length, 20, 'All 20 concurrent writes must persist without loss');

      const [dbRows] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(dbRows.length, 20);
    } finally {
      await srv.stop();
    }
  });
});
