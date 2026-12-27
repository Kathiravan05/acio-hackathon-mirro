/**
 * Real-MySQL Integration Suite: Backend Services (TC_SVC_002–006).
 * Executes auth, workspace, board, object, and eval services directly against real MySQL tables.
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  connectTestDatabase,
  configureAppPoolForTestDb,
  ensureTestSchema,
  requireLiveDb,
  makeTestRunPrefix,
  cleanupTestUsersAndBoards,
  seedUserWithSession,
  seedWorkspaceAndBoard,
} from '../setup/test-db.js';
import { verifyPassword, hashToken } from '../../src/utils/crypto.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let signupUser;
let loginUser;
let logoutUser;
let createWorkspace;
let renameWorkspace;
let deleteWorkspace;
let createBoard;
let updateBoard;
let updateBoardBackground;
let deleteBoard;
let createBoardObject;
let updateBoardObject;
let deleteBoardObject;
let batchMutateBoardObjects;
let createEvalSession;
const runPrefix = makeTestRunPrefix('svcdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ signupUser, loginUser, logoutUser } = await import('../../src/modules/authentication/auth.service.js'));
    ({ createWorkspace, renameWorkspace, deleteWorkspace } = await import('../../src/modules/workspaces/workspace.service.js'));
    ({ createBoard, updateBoard, updateBoardBackground, deleteBoard } = await import('../../src/modules/boards/board.service.js'));
    ({
      createBoardObject,
      updateBoardObject,
      deleteBoardObject,
      batchMutateBoardObjects,
    } = await import('../../src/modules/objects/object.service.js'));
    ({ createEvalSession } = await import('../../src/modules/eval/eval.service.js'));
  }
});

after(async () => {
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
  if (appPool) {
    await appPool.end().catch(() => {});
  }
});

describe('Backend Services — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_SVC_002 | auth.service validates signup/login, blocks duplicate email & bad password, and logs out cleanly', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const email = `${runPrefix}_ava@example.test`;
    const password = 'Password123!';
    let userId = null;

    try {
      assert.equal((await signupUser({ name: '', email: 'bad', password: '123' })).status, 400);

      const created = await signupUser({ name: 'Ava Real', email, password });
      assert.equal(created.status, 201);
      userId = created.body.user.id;

      // Read actual MySQL users & sessions rows to prove non-plaintext hashing
      const [uRows] = await db.pool.execute('SELECT password_hash FROM users WHERE id = ?', [userId]);
      assert.notEqual(uRows[0].password_hash, password);
      assert.match(uRows[0].password_hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/i);
      assert.equal(await verifyPassword(password, uRows[0].password_hash), true);

      const [sRows] = await db.pool.execute('SELECT token_hash FROM sessions WHERE token_hash = ?', [hashToken(created.body.token)]);
      assert.equal(sRows.length, 1);

      // Duplicate email -> 409 from real DB lookup
      assert.equal((await signupUser({ name: 'Dup', email, password })).status, 409);

      // Login wrong/right password
      assert.equal((await loginUser({ email, password: 'WrongPassword!' })).status, 401);
      const goodLogin = await loginUser({ email, password });
      assert.equal(goodLogin.status, 200);
      assert.ok(goodLogin.body.token);

      // Logout deletes real session row from MySQL
      const out = await logoutUser({ headers: { authorization: `Bearer ${goodLogin.body.token}` }, user: { id: userId } });
      assert.equal(out.status, 200);
      const [afterOut] = await db.pool.execute('SELECT token_hash FROM sessions WHERE token_hash = ?', [hashToken(goodLogin.body.token)]);
      assert.equal(afterOut.length, 0);
    } finally {
      if (userId) await cleanupTestUsersAndBoards(db.pool, { userIds: [userId] });
    }
  });

  test('TC_SVC_003 | workspace.service enforces non-empty names, owner-only rename/delete & keeps last workspace', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'WS Owner' });
    const member = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'WS Member' });
    const createdWsIds = [];
    try {
      assert.equal((await createWorkspace(owner.id, '   ')).status, 400);

      const ws1 = await createWorkspace(owner.id, 'Personal');
      assert.equal(ws1.status, 201);
      createdWsIds.push(ws1.body.workspace.id);

      // Cannot delete last owned workspace
      assert.equal((await deleteWorkspace(owner.id, ws1.body.workspace.id)).status, 400);

      const ws2 = await createWorkspace(owner.id, 'Design Team');
      assert.equal(ws2.status, 201);
      createdWsIds.push(ws2.body.workspace.id);

      // Valid ENUM role 'member' cannot rename
      await db.pool.execute(
        'INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)',
        [ws2.body.workspace.id, member.id, 'member'],
      );
      assert.equal((await renameWorkspace(owner.id, 'ws_missing', 'Renamed')).status, 404);
      assert.equal((await renameWorkspace(member.id, ws2.body.workspace.id, 'Hijack')).status, 403);

      const renamed = await renameWorkspace(owner.id, ws2.body.workspace.id, 'Product Team');
      assert.equal(renamed.status, 200);
      const [wsRow] = await db.pool.execute('SELECT name FROM workspaces WHERE id = ?', [ws2.body.workspace.id]);
      assert.equal(wsRow[0].name, 'Product Team');

      const delRes = await deleteWorkspace(owner.id, ws2.body.workspace.id);
      assert.equal(delRes.status, 200);
      assert.equal(delRes.body.fallbackWorkspaceId, ws1.body.workspace.id);
      const [gone] = await db.pool.execute('SELECT id FROM workspaces WHERE id = ?', [ws2.body.workspace.id]);
      assert.equal(gone.length, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, member.id], workspaceIds: createdWsIds });
    }
  });

  test('TC_SVC_004 | board.service enforces workspace access, template lookup, rename/move, bgColor hex & delete', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const other = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const ws1 = (await createWorkspace(owner.id, 'Home')).body.workspace.id;
    const ws2 = (await createWorkspace(owner.id, 'Team')).body.workspace.id;
    const wsOther = (await createWorkspace(other.id, 'Other')).body.workspace.id;
    let boardId = null;

    try {
      assert.equal((await createBoard(owner.id, { workspaceId: wsOther })).status, 403);
      assert.equal((await createBoard(owner.id, { workspaceId: ws1, templateId: 'tpl_missing' })).status, 404);

      const [tpls] = await db.pool.query('SELECT id FROM templates LIMIT 1');
      assert.ok(tpls.length > 0, 'Expected seeded starter template in real MySQL');

      const created = await createBoard(owner.id, { workspaceId: ws1, templateId: tpls[0].id, name: 'Sprint Real' });
      assert.equal(created.status, 201);
      boardId = created.body.board.id;
      const [seededObjs] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM board_objects WHERE board_id = ?', [boardId]);
      assert.ok(Number(seededObjs[0].cnt) >= 3);

      assert.equal((await updateBoard(owner.id, 'b_missing', { name: 'X' })).status, 404);
      assert.equal((await updateBoard(owner.id, boardId, {})).status, 400);
      assert.equal((await updateBoard(owner.id, boardId, { workspaceId: wsOther })).status, 403);

      const moved = await updateBoard(owner.id, boardId, { name: 'Sprint Moved', workspaceId: ws2 });
      assert.equal(moved.status, 200);
      assert.equal((await updateBoardBackground(owner.id, boardId, 'red;alert(1)')).status, 400);
      assert.equal((await updateBoardBackground(owner.id, boardId, '#0f172a')).status, 200);

      const [bRow] = await db.pool.execute('SELECT name, workspace_id, bg_color FROM boards WHERE id = ?', [boardId]);
      assert.equal(bRow[0].name, 'Sprint Moved');
      assert.equal(bRow[0].workspace_id, ws2);
      assert.equal(bRow[0].bg_color, '#0F172A');

      assert.equal((await deleteBoard(owner.id, boardId)).status, 200);
      const [gone] = await db.pool.execute('SELECT id FROM boards WHERE id = ?', [boardId]);
      assert.equal(gone.length, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, {
        userIds: [owner.id, other.id],
        boardIds: boardId ? [boardId] : [],
        workspaceIds: [ws1, ws2, wsOther],
      });
    }
  });

  test('TC_SVC_005 | object.service validates create/update/delete/batch and zeroes connector rotation', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });

    try {
      assert.equal((await createBoardObject(boardId, owner.id, { type: 'invalid_shape' })).status, 400);

      const connObj = await createBoardObject(boardId, owner.id, {
        type: 'connector',
        x: 100,
        y: 120,
        w: 200,
        h: -40,
        rotation: 45,
        text: 'Arrow',
      });
      assert.equal(connObj.status, 201);
      assert.equal(connObj.body.object.rotation, 0);

      const objId = connObj.body.object.id;
      const [persisted] = await db.pool.execute('SELECT type, rotation, text FROM board_objects WHERE id = ?', [objId]);
      assert.equal(persisted[0].rotation, 0);
      assert.equal(persisted[0].text, 'Arrow');

      assert.equal((await updateBoardObject(boardId, 'obj_missing', owner.id, { text: 'Hi' })).status, 404);
      assert.equal((await updateBoardObject(boardId, objId, owner.id, {})).status, 400);
      assert.equal((await updateBoardObject(boardId, objId, owner.id, { text: 'Updated', color: '#BFDBFE' })).status, 200);

      assert.equal((await batchMutateBoardObjects(boardId, owner.id, { updates: 'not-array' })).status, 400);
      const extra = await createBoardObject(boardId, owner.id, { type: 'sticky', x: 10, y: 10, text: 'To delete' });
      const batchRes = await batchMutateBoardObjects(boardId, owner.id, {
        updates: [{ id: objId, x: 30, y: 40, text: 'Batch Updated' }],
        deleteIds: [extra.body.object.id],
      });
      assert.equal(batchRes.status, 200);
      const [rows] = await db.pool.execute('SELECT id, text, x FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].text, 'Batch Updated');
      assert.equal(Number(rows[0].x), 30);

      assert.equal((await deleteBoardObject(boardId, 'obj_missing', owner.id)).status, 404);
      assert.equal((await deleteBoardObject(boardId, objId, owner.id)).status, 200);
      const [empty] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(empty.length, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_SVC_006 | eval.service blocks requests when ENABLE_EVAL_HOOKS is off and provisions 4 role tokens when enabled', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const prev = process.env.ENABLE_EVAL_HOOKS;
    let evalBoardId = null;
    try {
      delete process.env.ENABLE_EVAL_HOOKS;
      assert.equal((await createEvalSession()).status, 403);

      process.env.ENABLE_EVAL_HOOKS = 'true';
      const provisioned = await createEvalSession();
      assert.equal(provisioned.status, 201);
      evalBoardId = provisioned.body.board_id;

      const [members] = await db.pool.execute('SELECT user_id, role FROM board_members WHERE board_id = ?', [evalBoardId]);
      assert.equal(members.length, 4);
      const roles = new Set(members.map((m) => m.role));
      assert.deepEqual([...roles].sort(), ['commenter', 'editor', 'owner', 'viewer']);

      // Verify all 4 tokens exist as SHA-256 hashes in real MySQL sessions
      for (const key of ['owner_token', 'editor_token', 'commenter_token', 'viewer_token']) {
        const [s] = await db.pool.execute('SELECT token_hash FROM sessions WHERE token_hash = ?', [hashToken(provisioned.body[key])]);
        assert.equal(s.length, 1, `Missing session row for ${key}`);
      }
    } finally {
      if (prev === undefined) delete process.env.ENABLE_EVAL_HOOKS;
      else process.env.ENABLE_EVAL_HOOKS = prev;
      if (evalBoardId) {
        const [members] = await db.pool.execute('SELECT user_id FROM board_members WHERE board_id = ?', [evalBoardId]).catch(() => [[]]);
        const userIds = (members || []).map((m) => m.user_id);
        await cleanupTestUsersAndBoards(db.pool, { userIds, boardIds: [evalBoardId] });
      }
    }
  });
});
