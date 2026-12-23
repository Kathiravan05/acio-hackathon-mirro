// Comprehensive live API test suite: at least 1 success and 1 fail/error case
// for every M1 endpoint and feature.
// Requires a running server with ENABLE_EVAL_HOOKS=true.
// Run with: npm run test:api
import test from 'node:test';
import assert from 'node:assert/strict';

const BASE = (process.env.MIRRO_TEST_URL || 'http://localhost:3000').replace(/\/+$/, '');
const RUN_ID = `${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;

async function request(method, path, { token, body, redirect = 'follow' } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    redirect,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, headers: res.headers, data };
}

test('All endpoints & M1 features: success + fail/error cases', async (t) => {
  // 1. Health & HTML page routes
  await t.test('health and HTML page routes', async () => {
    const health = await request('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(
      health.data.evalHooksEnabled,
      true,
      'Start the server with ENABLE_EVAL_HOOKS=true before running npm run test:api',
    );

    const root = await request('GET', '/', { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get('location'), '/login');

    for (const page of ['/login', '/signup', '/dashboard', '/board/b_missing', '/share/tok_missing']) {
      const res = await request('GET', page);
      assert.equal(res.status, 200, `${page} should return 200 HTML`);
      assert.match(String(res.headers.get('content-type') || ''), /text\/html/i);
    }
  });

  // Shared state across feature subtests
  const emailA = `owner_${RUN_ID}@example.test`;
  const emailB = `collab_${RUN_ID}@example.test`;
  const pass = 'TestPass123!';
  let tokenA = '';
  let tokenB = '';
  let userBId = '';
  let wsDefaultA = '';
  let wsTeamA = '';
  let boardId = '';
  let evalBoardId = '';
  let evalOwnerToken = '';
  let createdShareToken = '';

  try {
    // 2. Auth: register, login, me, logout
    await t.test('auth register/login/me/logout (success + fail)', async () => {
      // Register fail: invalid input
      const badReg = await request('POST', '/api/auth/register', {
        body: { name: '', email: 'not-an-email', password: '123' },
      });
      assert.equal(badReg.status, 400);

      // Register success: User A and User B
      const regA = await request('POST', '/api/auth/register', {
        body: { name: 'Alice Test', email: emailA, password: pass },
      });
      assert.equal(regA.status, 201);
      assert.ok(regA.data.token);

      const regB = await request('POST', '/api/auth/signup', {
        body: { name: 'Bob Test', email: emailB, password: pass },
      });
      assert.equal(regB.status, 201);
      tokenB = regB.data.token;
      userBId = regB.data.user?.id;
      assert.ok(tokenB && userBId);

      // Register fail: duplicate email
      const dupReg = await request('POST', '/api/auth/register', {
        body: { name: 'Alice Dup', email: emailA, password: pass },
      });
      assert.equal(dupReg.status, 409);

      // Login fail: wrong password
      const badLogin = await request('POST', '/api/auth/login', {
        body: { email: emailA, password: 'WrongPassword!' },
      });
      assert.equal(badLogin.status, 401);

      // Login success
      const goodLogin = await request('POST', '/api/auth/login', {
        body: { email: emailA, password: pass },
      });
      assert.equal(goodLogin.status, 200);
      tokenA = goodLogin.data.token;
      assert.ok(tokenA);

      // /api/auth/me fail: missing & invalid token
      const meNoAuth = await request('GET', '/api/auth/me');
      assert.equal(meNoAuth.status, 401);
      const meBadAuth = await request('GET', '/api/auth/me', { token: 'invalid_token_xyz' });
      assert.equal(meBadAuth.status, 401);

      // /api/auth/me success
      const meA = await request('GET', '/api/auth/me', { token: tokenA });
      assert.equal(meA.status, 200);
      assert.equal(meA.data.user.email, emailA);
      assert.ok(Array.isArray(meA.data.workspaces) && meA.data.workspaces.length >= 1);
      wsDefaultA = meA.data.workspaces[0].id;

      // Logout fail: missing token
      const logoutFail = await request('POST', '/api/auth/logout');
      assert.equal(logoutFail.status, 401);

      // Logout success on regA token, then verify it returns 401
      const logoutOk = await request('POST', '/api/auth/logout', { token: regA.data.token });
      assert.equal(logoutOk.status, 200);
      const afterLogout = await request('GET', '/api/auth/me', { token: regA.data.token });
      assert.equal(afterLogout.status, 401);
    });

    // 3. Workspaces CRUD
    await t.test('workspaces CRUD (success + fail)', async () => {
      assert.equal((await request('GET', '/api/workspaces')).status, 401);
      const listOk = await request('GET', '/api/workspaces', { token: tokenA });
      assert.equal(listOk.status, 200);
      assert.ok(listOk.data.workspaces.length >= 1);

      // Create fail: empty name
      const createFail = await request('POST', '/api/workspaces', {
        token: tokenA,
        body: { name: '   ' },
      });
      assert.equal(createFail.status, 400);

      // Create success
      const createOk = await request('POST', '/api/workspaces', {
        token: tokenA,
        body: { name: 'Team Space' },
      });
      assert.equal(createOk.status, 201);
      wsTeamA = createOk.data.workspace.id;
      assert.ok(wsTeamA);

      // Rename fail: blank name + unauthorized other user
      const renameBlank = await request('PATCH', `/api/workspaces/${wsTeamA}`, {
        token: tokenA,
        body: { name: '' },
      });
      assert.equal(renameBlank.status, 400);

      const renameOther = await request('PATCH', `/api/workspaces/${wsTeamA}`, {
        token: tokenB,
        body: { name: 'Hacked' },
      });
      assert.equal(renameOther.status, 404);

      // Rename success
      const renameOk = await request('PATCH', `/api/workspaces/${wsTeamA}`, {
        token: tokenA,
        body: { name: 'Product Space' },
      });
      assert.equal(renameOk.status, 200);
      assert.equal(renameOk.data.workspace.name, 'Product Space');

      // Delete fail: other user cannot delete
      const delOther = await request('DELETE', `/api/workspaces/${wsTeamA}`, { token: tokenB });
      assert.equal(delOther.status, 404);

      // Delete fail: cannot delete last remaining workspace (User B only has 1)
      const meB = await request('GET', '/api/auth/me', { token: tokenB });
      const wsDefaultB = meB.data.workspaces[0].id;
      const delLast = await request('DELETE', `/api/workspaces/${wsDefaultB}`, { token: tokenB });
      assert.equal(delLast.status, 400);
    });

    // 4. Templates
    await t.test('templates (success + fail)', async () => {
      assert.equal((await request('GET', '/api/templates')).status, 401);
      const ok = await request('GET', '/api/templates', { token: tokenA });
      assert.equal(ok.status, 200);
      assert.ok(Array.isArray(ok.data.templates));
    });

    // 5. Boards CRUD & Move Board between workspaces
    await t.test('boards CRUD and move workspace (success + fail)', async () => {
      assert.equal((await request('GET', '/api/boards')).status, 401);
      assert.equal((await request('POST', '/api/boards', { body: { name: 'NoAuth' } })).status, 401);

      // Create fail: invalid workspaceId belonging to someone else / non-existent
      const badWs = await request('POST', '/api/boards', {
        token: tokenA,
        body: { name: 'Bad WS', workspaceId: 'ws_does_not_exist' },
      });
      assert.ok(badWs.status >= 400 && badWs.status < 500);

      // Create success (blank defaults to "Untitled - ...")
      const created = await request('POST', '/api/boards', {
        token: tokenA,
        body: { name: '', workspaceId: wsDefaultA },
      });
      assert.equal(created.status, 201);
      boardId = created.data.board.id;
      assert.match(created.data.board.name, /^Untitled - /);

      // List boards success
      const listA = await request('GET', '/api/boards', { token: tokenA });
      assert.equal(listA.status, 200);
      assert.ok(listA.data.boards.some((b) => b.id === boardId));

      // Non-member rename / delete / read fail (403)
      const otherRename = await request('PATCH', `/api/boards/${boardId}`, {
        token: tokenB,
        body: { name: 'Steal' },
      });
      assert.equal(otherRename.status, 403);

      const otherDel = await request('DELETE', `/api/boards/${boardId}`, { token: tokenB });
      assert.equal(otherDel.status, 403);

      // Rename success
      const renamed = await request('PATCH', `/api/boards/${boardId}`, {
        token: tokenA,
        body: { name: 'Smoke Board' },
      });
      assert.equal(renamed.status, 200);
      assert.equal(renamed.data.board.name, 'Smoke Board');

      // Move board fail: invalid workspace
      const badMove = await request('PATCH', `/api/boards/${boardId}`, {
        token: tokenA,
        body: { workspaceId: 'ws_does_not_exist' },
      });
      assert.ok(badMove.status >= 400 && badMove.status < 500);

      // Move board success
      const moved = await request('PATCH', `/api/boards/${boardId}`, {
        token: tokenA,
        body: { workspaceId: wsTeamA },
      });
      assert.equal(moved.status, 200);
      assert.equal(moved.data.board.workspaceId, wsTeamA);
      assert.equal(moved.data.board.workspaceName, 'Product Space');

      // Delete workspace safely moves board back to wsDefaultA instead of deleting it
      const delWs = await request('DELETE', `/api/workspaces/${wsTeamA}`, { token: tokenA });
      assert.equal(delWs.status, 200);
      const listAfterWsDel = await request('GET', '/api/boards', { token: tokenA });
      const stillThere = listAfterWsDel.data.boards.find((b) => b.id === boardId);
      assert.ok(stillThere, 'Board must survive workspace deletion');
      assert.equal(stillThere.workspaceId, wsDefaultA);
      wsTeamA = '';
    });

    // 6. Objects CRUD & Non-member access
    await t.test('objects CRUD and non-member 403 (success + fail)', async () => {
      assert.equal((await request('GET', `/api/boards/${boardId}/objects`)).status, 401);
      assert.equal(
        (await request('GET', `/api/boards/${boardId}/objects`, { token: tokenB })).status,
        403,
      );

      // Create object success (negative coordinates supported)
      const created = await request('POST', `/api/boards/${boardId}/objects`, {
        token: tokenA,
        body: { type: 'sticky', x: -120, y: 80, w: 220, h: 180, text: 'Hello' },
      });
      assert.equal(created.status, 201);
      const objId = created.data.id;

      // Read objects success
      const readOk = await request('GET', `/api/boards/${boardId}/objects`, { token: tokenA });
      assert.equal(readOk.status, 200);
      assert.ok(readOk.data.objects.some((o) => o.id === objId));

      // Patch fail (missing object) + success
      const patchMissing = await request('PATCH', `/api/boards/${boardId}/objects/obj_missing`, {
        token: tokenA,
        body: { text: 'Nope' },
      });
      assert.equal(patchMissing.status, 404);

      const patchOk = await request('PATCH', `/api/boards/${boardId}/objects/${objId}`, {
        token: tokenA,
        body: { text: 'Updated' },
      });
      assert.equal(patchOk.status, 200);

      // Delete fail (non-member & missing) + success
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/objects/${objId}`, { token: tokenB })).status,
        403,
      );
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/objects/obj_missing`, { token: tokenA })).status,
        404,
      );
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/objects/${objId}`, { token: tokenA })).status,
        200,
      );
    });

    // 7. Sharing, Members, Invite Links, Shared-by, and Workspace Privacy
    await t.test('sharing, members, share links, and shared-by privacy (success + fail)', async () => {
      // Access list fail (non-member) + success (owner)
      assert.equal(
        (await request('GET', `/api/boards/${boardId}/access`, { token: tokenB })).status,
        403,
      );
      const accOk = await request('GET', `/api/boards/${boardId}/access`, { token: tokenA });
      assert.equal(accOk.status, 200);
      assert.ok(Array.isArray(accOk.data.members));

      // Invite member fail: bad role, unknown email, non-owner
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/members`, {
          token: tokenA,
          body: { email: emailB, role: 'owner' },
        })).status,
        400,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/members`, {
          token: tokenA,
          body: { email: 'nobody_here@example.test', role: 'viewer' },
        })).status,
        404,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/members`, {
          token: tokenB,
          body: { email: emailB, role: 'editor' },
        })).status,
        403,
      );

      // Invite member success (Alice invites Bob as viewer)
      const invOk = await request('POST', `/api/boards/${boardId}/members`, {
        token: tokenA,
        body: { email: emailB, role: 'viewer' },
      });
      assert.equal(invOk.status, 200);

      // Bob sees "Shared by Alice Test" and NEVER sees Alice's private workspace name
      const listB = await request('GET', '/api/boards', { token: tokenB });
      const sharedBoard = listB.data.boards.find((b) => b.id === boardId);
      assert.ok(sharedBoard);
      assert.equal(sharedBoard.role, 'viewer');
      assert.equal(sharedBoard.sharedByName, 'Alice Test');
      assert.equal(sharedBoard.workspaceName, null);

      // Remove member fail (cannot remove owner, viewer cannot remove) + success
      const ownerId = accOk.data.members.find((m) => m.role === 'owner')?.userId;
      assert.ok(ownerId);
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/members/${ownerId}`, { token: tokenA })).status,
        400,
      );
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/members/${userBId}`, { token: tokenB })).status,
        403,
      );
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/members/${userBId}`, { token: tokenA })).status,
        200,
      );

      // Share links fail (role=owner, non-owner) + success
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/share-links`, {
          token: tokenA,
          body: { role: 'owner' },
        })).status,
        400,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/share-links`, {
          token: tokenB,
          body: { role: 'viewer' },
        })).status,
        403,
      );
      const linkOk = await request('POST', `/api/boards/${boardId}/share-links`, {
        token: tokenA,
        body: { role: 'editor', expiresInDays: 7 },
      });
      assert.equal(linkOk.status, 201);
      createdShareToken = linkOk.data.shareLink.token;

      // Preview share link fail (bad token) + success (shows inviter name, hides email)
      assert.equal((await request('GET', '/api/share/bad_token_123')).status, 404);
      const previewOk = await request('GET', `/api/share/${createdShareToken}`);
      assert.equal(previewOk.status, 200);
      assert.equal(previewOk.data.boardName, 'Smoke Board');
      assert.equal(previewOk.data.role, 'editor');
      assert.equal(previewOk.data.sharedByName, 'Alice Test');
      assert.equal(previewOk.data.sharedByEmail, undefined);

      // Join share link fail (no auth, bad token) + success
      assert.equal((await request('POST', `/api/share/${createdShareToken}/join`)).status, 401);
      assert.equal(
        (await request('POST', '/api/share/bad_token_123/join', { token: tokenB })).status,
        404,
      );
      const joinOk = await request('POST', `/api/share/${createdShareToken}/join`, {
        token: tokenB,
      });
      assert.equal(joinOk.status, 200);
      assert.equal(joinOk.data.role, 'editor');

      // Revoke share link fail (missing token, non-owner) + success
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/share-links/bad_token_123`, { token: tokenA })).status,
        404,
      );
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/share-links/${createdShareToken}`, { token: tokenB })).status,
        403,
      );
      assert.equal(
        (await request('DELETE', `/api/boards/${boardId}/share-links/${createdShareToken}`, { token: tokenA })).status,
        200,
      );
    });

    // 8. Board Activity Logs & Private User Audit Logs
    await t.test('activity logs and private audit isolation (success + fail)', async () => {
      assert.equal((await request('GET', `/api/boards/${boardId}/logs`)).status, 401);
      assert.equal((await request('GET', '/api/audit-logs')).status, 401);

      const boardLogs = await request('GET', `/api/boards/${boardId}/logs`, { token: tokenB });
      assert.equal(boardLogs.status, 200);
      assert.ok(boardLogs.data.logs.length > 0);

      const auditA = await request('GET', '/api/audit-logs', { token: tokenA });
      assert.equal(auditA.status, 200);
      assert.ok(auditA.data.logs.some((l) => l.action === 'board.renamed'));

      const auditB = await request('GET', '/api/audit-logs', { token: tokenB });
      assert.equal(auditB.status, 200);
      assert.equal(auditB.data.logs.some((l) => l.action === 'board.renamed'), false);
    });

    // 9. Eval Hook & Role Enforcement across all 4 roles
    await t.test('eval session and 4-role RBAC matrix', async () => {
      const session = await request('POST', '/api/eval/session');
      assert.equal(session.status, 201);
      const { board_id, owner_token, editor_token, commenter_token, viewer_token } = session.data;
      evalBoardId = board_id;
      evalOwnerToken = owner_token;
      assert.ok(board_id && owner_token && editor_token && commenter_token && viewer_token);

      // Viewer & commenter cannot write; editor can write but cannot rename board
      assert.equal(
        (await request('POST', `/api/boards/${board_id}/objects`, {
          token: viewer_token,
          body: { type: 'sticky', text: 'Denied' },
        })).status,
        403,
      );
      assert.equal(
        (await request('POST', `/api/boards/${board_id}/objects`, {
          token: commenter_token,
          body: { type: 'sticky', text: 'Denied' },
        })).status,
        403,
      );
      const edWrite = await request('POST', `/api/boards/${board_id}/objects`, {
        token: editor_token,
        body: { type: 'sticky', text: 'Allowed' },
      });
      assert.equal(edWrite.status, 201);
      assert.equal(
        (await request('PATCH', `/api/boards/${board_id}`, {
          token: editor_token,
          body: { name: 'Denied' },
        })).status,
        403,
      );

      // Bob (not a member of eval board) gets 403 on eval board logs
      assert.equal(
        (await request('GET', `/api/boards/${board_id}/logs`, { token: tokenB })).status,
        403,
      );
    });
  } finally {
    // Clean up test boards and extra workspaces
    if (boardId && tokenA) {
      await request('DELETE', `/api/boards/${boardId}`, { token: tokenA });
    }
    if (wsTeamA && tokenA) {
      await request('DELETE', `/api/workspaces/${wsTeamA}`, { token: tokenA });
    }
    if (evalBoardId && evalOwnerToken) {
      await request('DELETE', `/api/boards/${evalBoardId}`, { token: evalOwnerToken });
    }
  }
});
