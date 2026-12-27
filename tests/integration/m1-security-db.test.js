/**
 * Phase 3 — Dedicated M1 Auth, Workspaces, Boards, RBAC, IDOR & Cross-Workspace Security Suite.
 *
 * Tests against a real Mirro Express HTTP server backed by real MySQL (zero mocks):
 *   - Register, duplicate email rejection, login, invalid credentials, logout, expired/missing/tampered token
 *   - Workspace CRUD + cross-workspace unauthorized access prevention
 *   - Board CRUD + cross-board IDOR prevention (objects, comments, versions, logs, share links, members)
 *   - Share link lifecycle: create, preview, join, update role, revoke, expired token rejection
 *   - Preventing owner role downgrade & preventing self-escalation via invite/share-link
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  connectTestDatabase,
  ensureTestSchema,
  makeTestRunPrefix,
  cleanupTestUsersAndBoards,
  startIsolatedMirroServer,
  requireLiveDb,
} from '../setup/test-db.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let srv = null;
const runPrefix = makeTestRunPrefix('m1sec');
const createdUserIds = [];
const createdWorkspaceIds = [];
const createdBoardIds = [];

async function apiJson(method, route, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${srv.baseUrl}${route}`, {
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

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    await ensureTestSchema(db.pool);
    srv = await startIsolatedMirroServer({ enableEvalHooks: false, closePool: true });
  }
});

after(async () => {
  if (srv) await srv.close().catch(() => {});
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, {
      boardIds: [...new Set(createdBoardIds)],
      workspaceIds: [...new Set(createdWorkspaceIds)],
      userIds: [...new Set(createdUserIds)],
      emailPrefixes: [`${runPrefix}_`],
    }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
});

describe('Phase 3 — M1 Authentication, RBAC, IDOR & Cross-Workspace Isolation (Real MySQL)', () => {
  test('TC_M1_SEC_001 | Registration, login, invalid credentials, duplicate email, missing/invalid/expired token, logout', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const email = `${runPrefix}_alice@example.test`;
    const password = 'StrongPassword!2026';

    const reg = await apiJson('POST', '/api/auth/register', {
      body: { name: 'Alice Sec', email, password },
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.data.token);
    createdUserIds.push(reg.data.user.id);

    // Duplicate registration rejected
    const dup = await apiJson('POST', '/api/auth/register', {
      body: { name: 'Alice Dup', email, password },
    });
    assert.equal(dup.status, 409);

    // Wrong password rejected
    const badLogin = await apiJson('POST', '/api/auth/login', {
      body: { email, password: 'WrongPassword!' },
    });
    assert.equal(badLogin.status, 401);

    // Valid login succeeds
    const goodLogin = await apiJson('POST', '/api/auth/login', {
      body: { email, password },
    });
    assert.equal(goodLogin.status, 200);
    const activeToken = goodLogin.data.token;
    assert.equal((await apiJson('GET', '/api/auth/me', { token: activeToken })).status, 200);

    // Missing / malformed / invalid token -> 401
    assert.equal((await apiJson('GET', '/api/auth/me')).status, 401);
    assert.equal((await apiJson('GET', '/api/auth/me', { token: 'invalid_token_value' })).status, 401);

    // Expired session rejected -> 401
    await db.pool.execute(
      'UPDATE sessions SET expires_at = ? WHERE user_id = ?',
      [Date.now() - 5000, reg.data.user.id],
    );
    assert.equal((await apiJson('GET', '/api/auth/me', { token: activeToken })).status, 401);

    // Re-login and logout revokes token
    const relogin = await apiJson('POST', '/api/auth/login', { body: { email, password } });
    assert.equal(relogin.status, 200);
    assert.equal((await apiJson('POST', '/api/auth/logout', { token: relogin.data.token })).status, 200);
    assert.equal((await apiJson('GET', '/api/auth/me', { token: relogin.data.token })).status, 401);
  });

  test('TC_M1_SEC_002 | Cross-workspace and IDOR access across boards, objects, versions, comments, logs, and members is blocked', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const aliceReg = await apiJson('POST', '/api/auth/register', {
      body: { name: 'WS Alice', email: `${runPrefix}_wsa@example.test`, password: 'Password!123' },
    });
    const bobReg = await apiJson('POST', '/api/auth/register', {
      body: { name: 'WS Bob', email: `${runPrefix}_wsb@example.test`, password: 'Password!123' },
    });
    const aliceToken = aliceReg.data.token;
    const bobToken = bobReg.data.token;
    createdUserIds.push(aliceReg.data.user.id, bobReg.data.user.id);

    // Alice creates Workspace A and Board A with an object, comment, and version
    const wsA = await apiJson('POST', '/api/workspaces', {
      token: aliceToken,
      body: { name: 'Alice Private WS' },
    });
    assert.equal(wsA.status, 201);
    const wsAId = wsA.data.workspace.id;
    createdWorkspaceIds.push(wsAId);

    const brdA = await apiJson('POST', '/api/boards', {
      token: aliceToken,
      body: { name: 'Alice Secret Board', workspaceId: wsAId },
    });
    assert.equal(brdA.status, 201);
    const brdAId = brdA.data.board.id;
    createdBoardIds.push(brdAId);

    const objA = await apiJson('POST', '/api/boards/' + brdAId + '/objects', {
      token: aliceToken,
      body: { type: 'sticky', x: 40, y: 40, text: 'Secret Note' },
    });
    assert.equal(objA.status, 201);
    const objAId = objA.data.id;

    // Bob cannot rename/delete Alice's workspace (workspace.service returns 404 to prevent existence leakage)
    assert.equal((await apiJson('PATCH', `/api/workspaces/${wsAId}`, { token: bobToken, body: { name: 'Hijack' } })).status, 404);
    assert.equal((await apiJson('DELETE', `/api/workspaces/${wsAId}`, { token: bobToken })).status, 404);

    // Bob cannot create a board inside Alice's workspace
    const crossWsBoard = await apiJson('POST', '/api/boards', {
      token: bobToken,
      body: { name: 'Injected Board', workspaceId: wsAId },
    });
    assert.ok([403, 404].includes(crossWsBoard.status), `Expected 403/404, got ${crossWsBoard.status}`);

    // Bob cannot access ANY resource on Alice's board (IDOR checks)
    assert.equal((await apiJson('GET', `/api/boards/${brdAId}/objects`, { token: bobToken })).status, 403);
    assert.equal((await apiJson('POST', `/api/boards/${brdAId}/objects`, { token: bobToken, body: { type: 'sticky', text: 'Hack' } })).status, 403);
    assert.equal((await apiJson('PATCH', `/api/boards/${brdAId}/objects/${objAId}`, { token: bobToken, body: { text: 'Hack' } })).status, 403);
    assert.equal((await apiJson('DELETE', `/api/boards/${brdAId}/objects/${objAId}`, { token: bobToken })).status, 403);
    assert.equal((await apiJson('GET', `/api/boards/${brdAId}/comments`, { token: bobToken })).status, 403);
    assert.equal((await apiJson('GET', `/api/boards/${brdAId}/versions`, { token: bobToken })).status, 403);
    assert.equal((await apiJson('GET', `/api/boards/${brdAId}/logs`, { token: bobToken })).status, 403);
    assert.equal((await apiJson('GET', `/api/boards/${brdAId}/access`, { token: bobToken })).status, 403);
    assert.equal((await apiJson('PATCH', `/api/boards/${brdAId}`, { token: bobToken, body: { name: 'Stolen' } })).status, 403);
    assert.equal((await apiJson('DELETE', `/api/boards/${brdAId}`, { token: bobToken })).status, 403);

    // Bob's board listing must NOT contain Alice's board
    const bobBoards = await apiJson('GET', '/api/boards', { token: bobToken });
    assert.equal(bobBoards.status, 200);
    assert.equal(bobBoards.data.boards.some((b) => b.id === brdAId), false);
  });

  test('TC_M1_SEC_003 | Member invite, role change, share-link lifecycle, expired link, and privilege escalation prevention', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ownerReg = await apiJson('POST', '/api/auth/register', {
      body: { name: 'Owner Link', email: `${runPrefix}_own@example.test`, password: 'Password!123' },
    });
    const joinerReg = await apiJson('POST', '/api/auth/register', {
      body: { name: 'Joiner Link', email: `${runPrefix}_jnr@example.test`, password: 'Password!123' },
    });
    const ownerToken = ownerReg.data.token;
    const joinerToken = joinerReg.data.token;
    createdUserIds.push(ownerReg.data.user.id, joinerReg.data.user.id);

    const brd = await apiJson('POST', '/api/boards', {
      token: ownerToken,
      body: { name: 'Share Test Board' },
    });
    const boardId = brd.data.board.id;
    createdBoardIds.push(boardId);

    // Cannot create share link granting 'owner'
    assert.equal(
      (await apiJson('POST', `/api/boards/${boardId}/share-links`, {
        token: ownerToken,
        body: { role: 'owner' },
      })).status,
      400,
    );

    // Create viewer share link -> preview -> join -> verify read-only
    const linkRes = await apiJson('POST', `/api/boards/${boardId}/share-links`, {
      token: ownerToken,
      body: { role: 'viewer', expiresInDays: 7 },
    });
    assert.equal(linkRes.status, 201);
    const shareToken = linkRes.data.shareLink.token;

    const preview = await apiJson('GET', `/api/share/${shareToken}`);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.role, 'viewer');

    const joined = await apiJson('POST', `/api/share/${shareToken}/join`, { token: joinerToken });
    assert.equal(joined.status, 200);
    assert.equal((await apiJson('GET', `/api/boards/${boardId}/objects`, { token: joinerToken })).status, 200);
    assert.equal((await apiJson('POST', `/api/boards/${boardId}/objects`, { token: joinerToken, body: { type: 'sticky', text: 'No' } })).status, 403);

    // Joiner cannot manage members or share links
    assert.equal((await apiJson('POST', `/api/boards/${boardId}/share-links`, { token: joinerToken, body: { role: 'editor' } })).status, 403);
    assert.equal((await apiJson('DELETE', `/api/boards/${boardId}/members/${ownerReg.data.user.id}`, { token: joinerToken })).status, 403);

    // Owner upgrades joiner to editor -> can now create objects
    const upgrade = await apiJson('POST', `/api/boards/${boardId}/members`, {
      token: ownerToken,
      body: { email: joinerReg.data.user.email, role: 'editor' },
    });
    assert.equal(upgrade.status, 200);
    assert.equal((await apiJson('POST', `/api/boards/${boardId}/objects`, { token: joinerToken, body: { type: 'sticky', text: 'Yes' } })).status, 201);

    // Owner cannot downgrade themselves via member endpoint
    const selfDowngrade = await apiJson('POST', `/api/boards/${boardId}/members`, {
      token: ownerToken,
      body: { email: ownerReg.data.user.email, role: 'viewer' },
    });
    assert.ok([400, 403].includes(selfDowngrade.status), `Owner self-downgrade should be blocked, got ${selfDowngrade.status}`);

    // Update share link role, then expire it, then revoke it
    assert.equal(
      (await apiJson('PATCH', `/api/boards/${boardId}/share-links/${shareToken}`, {
        token: ownerToken,
        body: { role: 'commenter' },
      })).status,
      200,
    );
    await db.pool.execute('UPDATE share_links SET expires_at = ? WHERE token = ?', [Date.now() - 1000, shareToken]);
    assert.equal((await apiJson('GET', `/api/share/${shareToken}`)).status, 404);
    assert.equal((await apiJson('DELETE', `/api/boards/${boardId}/share-links/${shareToken}`, { token: ownerToken })).status, 200);
  });
});
