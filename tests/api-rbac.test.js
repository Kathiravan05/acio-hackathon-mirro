// Comprehensive live API test suite: at least 1 success and 1 fail/error case
// for every M1 endpoint and feature.
// Requires a running server with ENABLE_EVAL_HOOKS=true.
// Run with: npm run test:api
import test from 'node:test';
import assert from 'node:assert/strict';
import { connectTestDatabase, cleanupTestUsersAndBoards } from './setup/test-db.js';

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

function showApiCase(num, testing, returned) {
  if (process.env.MIRRO_VERBOSE !== '1') return;
  console.log(`\n  [API ${String(num).padStart(2, '0')}/11] Testing : ${testing}`);
  console.log(`                Returned: ${returned}`);
}

test('Live Server, Database & Multi-User Board Checks', async (t) => {
  // 1. Health & HTML page routes
  await t.test('01. Website pages load properly and server health check responds', async () => {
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
    showApiCase(
      1,
      'GET /api/health, GET / redirect, and HTML routes (/login, /signup, /dashboard, /board/:id, /share/:token)',
      `health=${health.status} (ok=${health.data.ok}, evalHooksEnabled=${health.data.evalHooksEnabled}), root=${root.status}->${root.headers.get('location')}, htmlPages=5/5 200`,
    );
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
    await t.test('02. Users can sign up, log in, load profile, and log out (blocks bad passwords)', async () => {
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

      // When direct test DB credentials are available, verify passwords are never stored plaintext
      const dbProbe = await connectTestDatabase();
      if (dbProbe.available && dbProbe.pool) {
        try {
          const [uRows] = await dbProbe.pool.execute(
            'SELECT password_hash FROM users WHERE email = ?',
            [emailA],
          );
          if (uRows.length > 0) {
            assert.notEqual(uRows[0].password_hash, pass, 'Plaintext password leaked into users table');
            assert.match(String(uRows[0].password_hash), /^[0-9a-f]{32}:[0-9a-f]{128}$/i);
          }
        } finally {
          await dbProbe.pool.end().catch(() => {});
        }
      }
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
      showApiCase(
        2,
        'Auth register/signup/login/me/logout (invalid, duplicate, wrong password, missing/revoked token, valid)',
        `badReg=${badReg.status}, regA=${regA.status}, regB=${regB.status}, dup=${dupReg.status}, badLogin=${badLogin.status}, login=${goodLogin.status}, meNoAuth=${meNoAuth.status}, meBad=${meBadAuth.status}, meOk=${meA.status}, logoutFail=${logoutFail.status}, logoutOk=${logoutOk.status}, afterLogout=${afterLogout.status}`,
      );
    });

    // 3. Workspaces CRUD
    await t.test('03. Workspaces can be created, renamed, and deleted while protecting boards', async () => {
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
      showApiCase(
        3,
        'Workspaces GET/POST/PATCH/DELETE (unauth, blank, other user isolation, delete last workspace guard)',
        `listOk=${listOk.status} (count=${listOk.data.workspaces.length}), createFail=${createFail.status}, createOk=${createOk.status}, renameBlank=${renameBlank.status}, renameOther=${renameOther.status}, renameOk=${renameOk.status} ("${renameOk.data.workspace.name}"), delOther=${delOther.status}, delLast=${delLast.status}`,
      );
    });

    // 4. Templates
    await t.test('04. Active starter board templates load for logged-in users', async () => {
      assert.equal((await request('GET', '/api/templates')).status, 401);
      const ok = await request('GET', '/api/templates', { token: tokenA });
      assert.equal(ok.status, 200);
      assert.ok(Array.isArray(ok.data.templates));
      showApiCase(
        4,
        'GET /api/templates (unauth 401 + authenticated list)',
        `unauth=401, ok=${ok.status} (templates=${ok.data.templates.length})`,
      );
    });

    // 5. Boards CRUD & Move Board between workspaces
    await t.test('05. Boards can be created from templates, renamed, moved between workspaces, and deleted', async () => {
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
      showApiCase(
        5,
        'Boards CRUD, default Untitled name, move workspace, non-member 403, and safe fallback on workspace delete',
        `badWs=${badWs.status}, created=${created.status} ("${created.data.board.name}"), otherRename=${otherRename.status}, otherDel=${otherDel.status}, renamed=${renamed.status} ("${renamed.data.board.name}"), badMove=${badMove.status}, moved=${moved.status}->"${moved.data.board.workspaceName}", afterWsDel=board survived in default workspace`,
      );
    });

    // 6. Objects CRUD, all 7 M2 object types, batch endpoint & non-member access
    await t.test('06. All 7 whiteboard shape types, colors, fonts, mirror, layers, and batch edits save to MySQL', async () => {
      assert.equal((await request('GET', `/api/boards/${boardId}/objects`)).status, 401);
      assert.equal(
        (await request('GET', `/api/boards/${boardId}/objects`, { token: tokenB })).status,
        403,
      );

      // Fail: invalid object type or fontFamily on POST
      const badType = await request('POST', `/api/boards/${boardId}/objects`, {
        token: tokenA,
        body: { type: 'invalid_shape', x: 0, y: 0 },
      });
      assert.equal(badType.status, 400);

      const badFont = await request('POST', `/api/boards/${boardId}/objects`, {
        token: tokenA,
        body: { type: 'sticky', fontFamily: 'invalid_font' },
      });
      assert.equal(badFont.status, 400);

      // Success: create all 7 M2 object types (including halfcircle, signed connector delta, rotation & style)
      const createdByType = {};
      const samples = [
        { type: 'sticky', x: -120, y: 80, w: 220, h: 180, text: 'Hello sticky' },
        { type: 'rect', x: 160, y: 80, w: 220, h: 140, text: 'Box' },
        { type: 'ellipse', x: 440, y: 80, w: 190, h: 140, text: 'Oval' },
        {
          type: 'halfcircle',
          x: 440,
          y: 260,
          w: 200,
          h: 120,
          text: 'Dome',
          color: '#DDD6FE',
          textColor: '#4C1D95',
          fontFamily: 'serif',
          fontSize: 18,
          isBold: true,
          isItalic: true,
          flipX: false,
          flipY: true,
          rotation: 45,
        },
        {
          type: 'text',
          x: 160,
          y: -40,
          w: 220,
          h: 48,
          text: 'Heading',
          isBold: true,
          isItalic: true,
          bgColor: '#fef08a',
        },
        { type: 'connector', x: 400, y: 200, w: -180, h: -60, color: '#334155' },
        { type: 'frame', x: -180, y: -90, w: 900, h: 420, text: 'Sprint Frame' },
      ];
      for (const sample of samples) {
        const res = await request('POST', `/api/boards/${boardId}/objects`, {
          token: tokenA,
          body: sample,
        });
        assert.equal(res.status, 201, `Creating ${sample.type} should return 201`);
        assert.equal(res.data.object.type, sample.type);
        createdByType[sample.type] = res.data.object;
      }
      assert.equal(createdByType.connector.w, -180);
      assert.equal(createdByType.connector.h, -60);
      assert.equal(createdByType.halfcircle.rotation, 45);
      assert.equal(createdByType.halfcircle.textColor, '#4C1D95');
      assert.equal(createdByType.halfcircle.fontFamily, 'serif');
      assert.equal(createdByType.halfcircle.fontSize, 18);
      assert.equal(createdByType.halfcircle.isBold, true);
      assert.equal(createdByType.halfcircle.isItalic, true);
      assert.equal(createdByType.halfcircle.flipX, false);
      assert.equal(createdByType.halfcircle.flipY, true);
      assert.equal(createdByType.text.bgColor, '#FEF08A');
      assert.equal(createdByType.text.isBold, true);
      assert.equal(createdByType.text.isItalic, true);

      const objId = createdByType.sticky.id;

      // Read objects success (all 7 present, with strict JS booleans & bgColor)
      const readOk = await request('GET', `/api/boards/${boardId}/objects`, { token: tokenA });
      assert.equal(readOk.status, 200);
      assert.equal(readOk.data.objects.length, 7);
      const readHalf = readOk.data.objects.find((o) => o.id === createdByType.halfcircle.id);
      assert.strictEqual(readHalf.isBold, true);
      assert.strictEqual(readHalf.isItalic, true);
      assert.strictEqual(readHalf.flipX, false);
      assert.strictEqual(readHalf.flipY, true);
      const readText = readOk.data.objects.find((o) => o.id === createdByType.text.id);
      assert.equal(readText.bgColor, '#FEF08A');

      // Patch fail (missing object, invalid type, invalid fontFamily, empty body) + success (returns updated object)
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/objects/obj_missing`, {
          token: tokenA,
          body: { text: 'Nope' },
        })).status,
        404,
      );
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/objects/${objId}`, {
          token: tokenA,
          body: { type: 'bad_type' },
        })).status,
        400,
      );
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/objects/${objId}`, {
          token: tokenA,
          body: { fontFamily: 'comic_unknown' },
        })).status,
        400,
      );
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/objects/${objId}`, {
          token: tokenA,
          body: {},
        })).status,
        400,
      );

      const patchOk = await request('PATCH', `/api/boards/${boardId}/objects/${objId}`, {
        token: tokenA,
        body: {
          text: 'Updated',
          color: '#1E293B',
          textColor: '#FFFFFF',
          fontFamily: 'mono',
          fontSize: 24,
          isBold: true,
          isItalic: true,
          bgColor: '#0f172a',
          flipX: true,
          flipY: false,
          textAlign: 'right',
          textVAlign: 'bottom',
          rotation: -45,
        },
      });
      assert.equal(patchOk.status, 200);
      assert.equal(patchOk.data.object.text, 'Updated');
      assert.equal(patchOk.data.object.color, '#1E293B');
      assert.equal(patchOk.data.object.textColor, '#FFFFFF');
      assert.equal(patchOk.data.object.fontFamily, 'mono');
      assert.equal(patchOk.data.object.fontSize, 24);
      assert.strictEqual(patchOk.data.object.isBold, true);
      assert.strictEqual(patchOk.data.object.isItalic, true);
      assert.equal(patchOk.data.object.bgColor, '#0F172A');
      assert.strictEqual(patchOk.data.object.flipX, true);
      assert.strictEqual(patchOk.data.object.flipY, false);
      assert.equal(patchOk.data.object.textAlign, 'right');
      assert.equal(patchOk.data.object.textVAlign, 'bottom');
      assert.equal(patchOk.data.object.rotation, 315);

      // Invalid textAlign / textVAlign must return 400
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects`, {
          token: tokenA,
          body: { type: 'sticky', textAlign: 'justify' },
        })).status,
        400,
      );
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/objects/${objId}`, {
          token: tokenA,
          body: { textVAlign: 'baseline' },
        })).status,
        400,
      );

      // Clear text object bgColor back to ''
      const clearBg = await request('PATCH', `/api/boards/${boardId}/objects/${createdByType.text.id}`, {
        token: tokenA,
        body: { bgColor: '' },
      });
      assert.equal(clearBg.status, 200);
      assert.equal(clearBg.data.object.bgColor, '');

      // Board canvas background color (401 unauth, 403 non-member, 400 invalid, 200 valid + persists in /api/auth/me)
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/background`, {
          body: { bgColor: '#1E293B' },
        })).status,
        401,
      );
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/background`, {
          token: tokenB,
          body: { bgColor: '#1E293B' },
        })).status,
        403,
      );
      assert.equal(
        (await request('PATCH', `/api/boards/${boardId}/background`, {
          token: tokenA,
          body: { bgColor: 'not-a-hex' },
        })).status,
        400,
      );
      const bgOk = await request('PATCH', `/api/boards/${boardId}/background`, {
        token: tokenA,
        body: { bgColor: '#1e293b' },
      });
      assert.equal(bgOk.status, 200);
      assert.equal(bgOk.data.bgColor, '#1E293B');

      const meAfterBg = await request('GET', '/api/auth/me', { token: tokenA });
      assert.equal(meAfterBg.status, 200);
      const updatedBoard = meAfterBg.data.boards.find((b) => b.id === boardId);
      assert.ok(updatedBoard);
      assert.equal(updatedBoard.bgColor, '#1E293B');

      // Reset board background back to default
      const bgReset = await request('PATCH', `/api/boards/${boardId}/background`, {
        token: tokenA,
        body: { bgColor: '#F8FAFC' },
      });
      assert.equal(bgReset.status, 200);
      assert.equal(bgReset.data.bgColor, '#F8FAFC');

      // Batch endpoint fail (no auth, non-member, empty payload, >500 items)
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects/batch`, {
          body: { deleteIds: [objId] },
        })).status,
        401,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects/batch`, {
          token: tokenB,
          body: { deleteIds: [objId] },
        })).status,
        403,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects/batch`, {
          token: tokenA,
          body: {},
        })).status,
        400,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects/batch`, {
          token: tokenA,
          body: { deleteIds: Array.from({ length: 501 }, (_, i) => `obj_${i}`) },
        })).status,
        400,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects/batch`, {
          token: tokenA,
          body: { updates: [{ id: createdByType.rect.id, fontFamily: 'invalid_font' }] },
        })).status,
        400,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects/batch`, {
          token: tokenA,
          body: { updates: [{ id: createdByType.rect.id, textAlign: 'justify' }] },
        })).status,
        400,
      );
      assert.equal(
        (await request('POST', `/api/boards/${boardId}/objects/batch`, {
          token: tokenA,
          body: { updates: [{ id: createdByType.rect.id, textVAlign: 'baseline' }] },
        })).status,
        400,
      );

      // Batch update success (multi-select move, color, text color, font, bold/italic, bg, mirror, rotation)
      const batchUpdate = await request('POST', `/api/boards/${boardId}/objects/batch`, {
        token: tokenA,
        body: {
          updates: [
            {
              id: createdByType.rect.id,
              x: 200,
              y: 120,
              color: '#FED7AA',
              textColor: '#7C2D12',
              fontFamily: 'hand',
              isBold: false,
              isItalic: true,
              flipX: true,
              flipY: true,
              textAlign: 'center',
              textVAlign: 'middle',
              zIndex: 50,
              rotation: 90,
            },
            { id: createdByType.ellipse.id, x: 480, y: 120, fontSize: 16, bgColor: '#dbeafe', zIndex: 10 },
            { id: 'obj_not_on_board', x: 999 },
          ],
        },
      });
      assert.equal(batchUpdate.status, 200);
      assert.equal(batchUpdate.data.updated, 2);

      // Verify batch update persisted new style/mirror fields and GET sorts by zIndex ASC
      const afterBatch = await request('GET', `/api/boards/${boardId}/objects`, { token: tokenA });
      assert.equal(afterBatch.status, 200);
      const batchRect = afterBatch.data.objects.find((o) => o.id === createdByType.rect.id);
      assert.strictEqual(batchRect.isBold, false);
      assert.strictEqual(batchRect.isItalic, true);
      assert.strictEqual(batchRect.flipX, true);
      assert.strictEqual(batchRect.flipY, true);
      assert.equal(batchRect.textAlign, 'center');
      assert.equal(batchRect.textVAlign, 'middle');
      assert.equal(batchRect.zIndex, 50);
      const batchEllipse = afterBatch.data.objects.find((o) => o.id === createdByType.ellipse.id);
      assert.equal(batchEllipse.bgColor, '#DBEAFE');
      assert.equal(batchEllipse.zIndex, 10);
      const rectIdx = afterBatch.data.objects.findIndex((o) => o.id === createdByType.rect.id);
      const ellipseIdx = afterBatch.data.objects.findIndex((o) => o.id === createdByType.ellipse.id);
      assert.ok(rectIdx > ellipseIdx, 'Higher zIndex rect must come after lower zIndex ellipse in GET response');

      // Single PATCH zIndex works and persists
      const patchZ = await request('PATCH', `/api/boards/${boardId}/objects/${createdByType.rect.id}`, {
        token: tokenA,
        body: { zIndex: 0 },
      });
      assert.equal(patchZ.status, 200);
      assert.equal(patchZ.data.object.zIndex, 0);

      // Batch delete success
      const batchDel = await request('POST', `/api/boards/${boardId}/objects/batch`, {
        token: tokenA,
        body: {
          deleteIds: [
            createdByType.rect.id,
            createdByType.ellipse.id,
            createdByType.halfcircle.id,
            createdByType.text.id,
            createdByType.connector.id,
            createdByType.frame.id,
          ],
        },
      });
      assert.equal(batchDel.status, 200);
      assert.equal(batchDel.data.deleted, 6);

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
      showApiCase(
        6,
        'Objects CRUD (all 7 types), font/bold/italic/bgColor/mirror/textAlign/textVAlign/zIndex/rotation, board bgColor, and batch update/delete',
        `badType=${badType.status}, badFont=${badFont.status}, created=${readOk.data.objects.length}/7, patchOk=${patchOk.status} (align=${patchOk.data.object.textAlign}/${patchOk.data.object.textVAlign}, flipX=${patchOk.data.object.flipX}, rot=${patchOk.data.object.rotation}), clearBg="${clearBg.data.object.bgColor}", boardBg=${bgOk.status} (${bgOk.data.bgColor}), batchUpdated=${batchUpdate.data.updated}, zOrderSorted=ok, batchDeleted=${batchDel.data.deleted}`,
      );
    });

    // 7. Sharing, Members, Invite Links, Shared-by, and Workspace Privacy
    await t.test('07. Collaborator invites and expiring share links enforce privacy and prevent owner downgrade', async () => {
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
      showApiCase(
        7,
        'Sharing members, private workspace isolation, expiring share links, preview/join/revoke (success + fail)',
        `accessOk=${accOk.status}, inviteOk=${invOk.status}, sharedBy="${sharedBoard.sharedByName}", leakedWorkspace=${sharedBoard.workspaceName}, linkCreated=${linkOk.status}, previewOk=${previewOk.status} (emailHidden=${previewOk.data.sharedByEmail === undefined}), joinOk=${joinOk.status} (role=${joinOk.data.role}), revokeOk=200`,
      );
    });

    // 8. Board Activity Logs & Private User Audit Logs
    await t.test('08. Board activity history and private personal audit logs stay strictly isolated per user', async () => {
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
      showApiCase(
        8,
        'Board activity logs + private user audit log isolation',
        `boardLogs=${boardLogs.status} (count=${boardLogs.data.logs.length}), ownerAuditHasRename=true, collaboratorAuditHasRename=false`,
      );
    });

    // 9. Eval Hook & Role Enforcement across all 4 roles
    await t.test('09. Owner, editor, commenter, and viewer role restrictions block unauthorized edits', async () => {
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

      // Background color requires editor or owner (viewer/commenter 403, editor 200)
      assert.equal(
        (await request('PATCH', `/api/boards/${board_id}/background`, {
          token: viewer_token,
          body: { bgColor: '#FEF3C7' },
        })).status,
        403,
      );
      assert.equal(
        (await request('PATCH', `/api/boards/${board_id}/background`, {
          token: commenter_token,
          body: { bgColor: '#FEF3C7' },
        })).status,
        403,
      );
      const edBg = await request('PATCH', `/api/boards/${board_id}/background`, {
        token: editor_token,
        body: { bgColor: '#fef3c7' },
      });
      assert.equal(edBg.status, 200);
      assert.equal(edBg.data.bgColor, '#FEF3C7');

      // Bob (not a member of eval board) gets 403 on eval board logs
      assert.equal(
        (await request('GET', `/api/boards/${board_id}/logs`, { token: tokenB })).status,
        403,
      );
      showApiCase(
        9,
        'POST /api/eval/session + 4-role RBAC matrix (owner/editor/commenter/viewer + outsider)',
        `evalSession=${session.status}, viewerWrite=403, commenterWrite=403, editorWrite=${edWrite.status}, editorRename=403, viewerBg=403, commenterBg=403, editorBg=${edBg.status} (${edBg.data.bgColor}), outsiderLogs=403`,
      );
    });

    // 10. M4: Version History, Compaction & Reversible Restore in real MySQL (preserving anchored comments)
    await t.test('10. Version history checkpoints, compaction, and reversible restore preserve objects and comments in MySQL', async () => {
      const m4Board = await request('POST', '/api/boards', {
        token: tokenA,
        body: { name: 'M4 Live Restore Board', workspaceId: wsDefaultA },
      });
      assert.equal(m4Board.status, 201);
      const m4BoardId = m4Board.data.board.id;

      try {
        // Invite Bob as commenter
        const inv = await request('POST', `/api/boards/${m4BoardId}/members`, {
          token: tokenA,
          body: { email: emailB, role: 'commenter' },
        });
        assert.equal(inv.status, 200);

        // Create two objects & anchor a comment to obj1
        const o1 = await request('POST', `/api/boards/${m4BoardId}/objects`, {
          token: tokenA,
          body: { type: 'sticky', x: 40, y: 40, text: 'Sticky One' },
        });
        const o2 = await request('POST', `/api/boards/${m4BoardId}/objects`, {
          token: tokenA,
          body: { type: 'rect', x: 320, y: 40, text: 'Box Two' },
        });
        assert.equal(o1.status, 201);
        assert.equal(o2.status, 201);
        const obj1Id = o1.data.object.id;
        const obj2Id = o2.data.object.id;

        const cmt = await request('POST', `/api/boards/${m4BoardId}/comments`, {
          token: tokenB,
          body: { body: 'Keep anchored after restore', objectId: obj1Id },
        });
        assert.equal(cmt.status, 201);

        // Commenter cannot save versions (403); Owner saves Checkpoint 1 (201)
        assert.equal(
          (await request('POST', `/api/boards/${m4BoardId}/versions`, {
            token: tokenB,
            body: { label: 'Blocked' },
          })).status,
          403,
        );
        const v1 = await request('POST', `/api/boards/${m4BoardId}/versions`, {
          token: tokenA,
          body: { label: 'Checkpoint 1' },
        });
        assert.equal(v1.status, 201);
        const versionId = v1.data.version.id;
        assert.equal(v1.data.version.objectCount, 2);

        // GET /versions returns metadata without raw stateBlob
        const listVer = await request('GET', `/api/boards/${m4BoardId}/versions`, { token: tokenA });
        assert.equal(listVer.status, 200);
        assert.ok(listVer.data.versions.some((v) => v.id === versionId));
        assert.equal(listVer.data.versions[0].stateBlob, undefined);

        // Delete obj2 then restore Checkpoint 1
        assert.equal(
          (await request('DELETE', `/api/boards/${m4BoardId}/objects/${obj2Id}`, { token: tokenA })).status,
          200,
        );
        assert.equal(
          (await request('GET', `/api/boards/${m4BoardId}/objects`, { token: tokenA })).data.objects.length,
          1,
        );

        // Missing version returns 404; commenter restore returns 403
        assert.equal(
          (await request('POST', `/api/boards/${m4BoardId}/versions/ver_missing/restore`, { token: tokenA })).status,
          404,
        );
        assert.equal(
          (await request('POST', `/api/boards/${m4BoardId}/versions/${versionId}/restore`, { token: tokenB })).status,
          403,
        );

        const restored = await request('POST', `/api/boards/${m4BoardId}/versions/${versionId}/restore`, {
          token: tokenA,
        });
        assert.equal(restored.status, 200);
        assert.equal(restored.data.objectCount, 2);
        assert.ok(restored.data.backupVersionId);

        // Both objects restored AND object-anchored comment still points to obj1Id
        const objsAfter = await request('GET', `/api/boards/${m4BoardId}/objects`, { token: tokenA });
        assert.equal(objsAfter.status, 200);
        assert.equal(objsAfter.data.objects.length, 2);

        const cmtsAfter = await request('GET', `/api/boards/${m4BoardId}/comments`, { token: tokenB });
        assert.equal(cmtsAfter.status, 200);
        assert.equal(cmtsAfter.data.comments[0].objectId, obj1Id);

        // Manual compaction (commenter 403, owner 200)
        assert.equal(
          (await request('POST', `/api/boards/${m4BoardId}/compact`, { token: tokenB })).status,
          403,
        );
        const compacted = await request('POST', `/api/boards/${m4BoardId}/compact`, { token: tokenA });
        assert.equal(compacted.status, 200);
        assert.equal(compacted.data.compaction.objectCount, 2);

        showApiCase(
          10,
          'M4 versions list/save/restore/compact + retaining board_comments.object_id across real MySQL restore',
          `saved=${v1.status}, restored=${restored.status} (objs=${objsAfter.data.objects.length}, commentObjectId=${cmtsAfter.data.comments[0].objectId}), compacted=${compacted.status}`,
        );
      } finally {
        await request('DELETE', `/api/boards/${m4BoardId}`, { token: tokenA });
      }
    });

    // 11. M5: Comments, @all/Self/Duplicate-Name/Non-Member Validation & Private Notifications in real MySQL
    await t.test('11. Threaded comments, @all, self-mention/duplicate-name guards, and private notifications persist in MySQL', async () => {
      // Register a 3rd user with the same display name as Bob ("Bob Test") and a viewer-role eval board
      const emailBob2 = `collab2_${RUN_ID}@example.test`;
      const regBob2 = await request('POST', '/api/auth/register', {
        body: { name: 'Bob Test', email: emailBob2, password: pass },
      });
      assert.equal(regBob2.status, 201);
      const tokenBob2 = regBob2.data.token;

      const m5Board = await request('POST', '/api/boards', {
        token: tokenA,
        body: { name: 'M5 Live Comments Board', workspaceId: wsDefaultA },
      });
      assert.equal(m5Board.status, 201);
      const m5BoardId = m5Board.data.board.id;

      const outsiderEmail = `outsider_${RUN_ID}@example.test`;
      const regOutsider = await request('POST', '/api/auth/register', {
        body: { name: 'Outsider Eve', email: outsiderEmail, password: pass },
      });
      assert.equal(regOutsider.status, 201);
      const tokenOutsider = regOutsider.data.token;

      try {
        // Invite Bob1 (commenter), Bob2 (viewer)
        assert.equal(
          (await request('POST', `/api/boards/${m5BoardId}/members`, {
            token: tokenA,
            body: { email: emailB, role: 'commenter' },
          })).status,
          200,
        );
        assert.equal(
          (await request('POST', `/api/boards/${m5BoardId}/members`, {
            token: tokenA,
            body: { email: emailBob2, role: 'viewer' },
          })).status,
          200,
        );
        const objRes = await request('POST', `/api/boards/${m5BoardId}/objects`, {
          token: tokenA,
          body: { type: 'sticky', x: 100, y: 120, text: 'Review card' },
        });
        assert.equal(objRes.status, 201);
        const objId = objRes.data.object.id;

        // Outsider blocked (403); viewer can read (200) but cannot post (403)
        assert.equal(
          (await request('GET', `/api/boards/${m5BoardId}/comments`, { token: tokenOutsider })).status,
          403,
        );
        assert.equal(
          (await request('GET', `/api/boards/${m5BoardId}/comments`, { token: tokenBob2 })).status,
          200,
        );
        assert.equal(
          (await request('POST', `/api/boards/${m5BoardId}/comments`, {
            token: tokenBob2,
            body: { body: 'Viewer denied', objectId: objId },
          })).status,
          403,
        );

        // Self-mention -> 400
        const selfMention = await request('POST', `/api/boards/${m5BoardId}/comments`, {
          token: tokenA,
          body: { body: `Pinging @${emailA}`, objectId: objId },
        });
        assert.equal(selfMention.status, 400);
        assert.match(selfMention.data.error, /cannot mention yourself/i);

        // Non-member mention -> 400
        const outsiderMention = await request('POST', `/api/boards/${m5BoardId}/comments`, {
          token: tokenA,
          body: { body: `Hey @${outsiderEmail}`, objectId: objId },
        });
        assert.equal(outsiderMention.status, 400);
        assert.match(outsiderMention.data.error, /not part of this board/i);

        // Duplicate display name -> 400 asking for email; exact email -> 201
        const dupName = await request('POST', `/api/boards/${m5BoardId}/comments`, {
          token: tokenA,
          body: { body: 'Hey @Bob check this', objectId: objId },
        });
        assert.equal(dupName.status, 400);
        assert.match(dupName.data.error, /email address/i);

        const exactMention = await request('POST', `/api/boards/${m5BoardId}/comments`, {
          token: tokenA,
          body: { body: `Hey @${emailB} check exact email`, objectId: objId },
        });
        assert.equal(exactMention.status, 201);
        const exactCommentId = exactMention.data.comment.id;

        // @all mentions both Bobs (excluding author Alice) and notifies both
        const allMention = await request('POST', `/api/boards/${m5BoardId}/comments`, {
          token: tokenA,
          body: { body: 'Heads up @all please review', objectId: objId },
        });
        assert.equal(allMention.status, 201);
        assert.equal(allMention.data.comment.mentions.length, 2);

        // Bob1 replies -> Alice gets comment_reply notification
        const reply = await request('POST', `/api/boards/${m5BoardId}/comments`, {
          token: tokenB,
          body: { body: 'Looks good!', parentId: allMention.data.comment.id },
        });
        assert.equal(reply.status, 201);

        // Non-author Bob1 cannot edit Alice's comment (403); Alice edits own comment (200); Bob1 resolves (200)
        assert.equal(
          (await request('PATCH', `/api/boards/${m5BoardId}/comments/${exactCommentId}`, {
            token: tokenB,
            body: { body: 'Hijack' },
          })).status,
          403,
        );
        assert.equal(
          (await request('PATCH', `/api/boards/${m5BoardId}/comments/${exactCommentId}`, {
            token: tokenA,
            body: { body: `Updated for @${emailB}` },
          })).status,
          200,
        );
        const resolved = await request('PATCH', `/api/boards/${m5BoardId}/comments/${exactCommentId}/resolve`, {
          token: tokenB,
          body: { resolved: true },
        });
        assert.equal(resolved.status, 200);
        assert.equal(resolved.data.comment.isResolved, true);

        // Private notifications check & cross-user isolation
        const notifsA = await request('GET', '/api/notifications', { token: tokenA });
        const notifsB = await request('GET', '/api/notifications', { token: tokenB });
        const notifsB2 = await request('GET', '/api/notifications', { token: tokenBob2 });
        assert.equal(notifsA.status, 200);
        assert.ok(notifsA.data.notifications.some((n) => n.type === 'comment_reply'));
        assert.ok(notifsB.data.notifications.some((n) => n.type === 'mention'));
        assert.ok(notifsB2.data.notifications.some((n) => n.type === 'mention' && n.boardId === m5BoardId));

        const aliceNotifId = notifsA.data.notifications[0].id;
        assert.equal(
          (await request('POST', `/api/notifications/${aliceNotifId}/read`, { token: tokenB })).status,
          404,
        );
        assert.equal(
          (await request('POST', `/api/notifications/${aliceNotifId}/read`, { token: tokenA })).status,
          200,
        );
        assert.equal(
          (await request('POST', '/api/notifications/read-all', { token: tokenB })).status,
          200,
        );

        // Delete root thread cascades reply
        assert.equal(
          (await request('DELETE', `/api/boards/${m5BoardId}/comments/${allMention.data.comment.id}`, {
            token: tokenA,
          })).status,
          200,
        );
        const afterDel = await request('GET', `/api/boards/${m5BoardId}/comments`, { token: tokenA });
        assert.equal(afterDel.data.comments.length, 1);

        showApiCase(
          11,
          'M5 comments, @all/self/dup-name/outsider validation, replies, resolve, cascade delete & notification isolation',
          `viewerPost=403, self=${selfMention.status}, outsider=${outsiderMention.status}, dup=${dupName.status}, exact=${exactMention.status}, @all=${allMention.status} (targets=${allMention.data.comment.mentions.length}), resolved=${resolved.data.comment.isResolved}, isolatedRead=404`,
        );
      } finally {
        await request('DELETE', `/api/boards/${m5BoardId}`, { token: tokenA });
      }
    });
  } finally {
    // Clean up test boards, extra workspaces, AND all created test/eval user accounts
    if (boardId && tokenA) {
      await request('DELETE', `/api/boards/${boardId}`, { token: tokenA });
    }
    if (wsTeamA && tokenA) {
      await request('DELETE', `/api/workspaces/${wsTeamA}`, { token: tokenA });
    }
    if (evalBoardId && evalOwnerToken) {
      await request('DELETE', `/api/boards/${evalBoardId}`, { token: evalOwnerToken });
    }
    const dbCleanup = await connectTestDatabase();
    if (dbCleanup.available && dbCleanup.pool) {
      try {
        await cleanupTestUsersAndBoards(dbCleanup.pool, {
          emailPrefixes: [
            `owner_${RUN_ID}`,
            `collab_${RUN_ID}`,
            `collab2_${RUN_ID}`,
            `outsider_${RUN_ID}`,
            `eval_${evalBoardId || '__none__'}`,
          ],
          boardIds: [boardId, evalBoardId].filter(Boolean),
          workspaceIds: [wsTeamA, wsDefaultA].filter(Boolean),
        });
      } catch {
        // Keep cleanup non-fatal so original assertion errors remain visible
      } finally {
        await dbCleanup.pool.end().catch(() => {});
      }
    }
  }
});
