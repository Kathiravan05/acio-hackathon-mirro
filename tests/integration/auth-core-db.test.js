/**
 * Real-MySQL Integration Suite: Authentication & RBAC Core Checks (TC_AUTH_001–007).
 * Every test reads/writes real MySQL rows (`users`, `sessions`, `board_members`, `share_links`)
 * through actual Mirro services/middleware. ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable.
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
  seedBoardMember,
} from '../setup/test-db.js';
import { createMockRes, createMockNext } from '../setup/test-setup.js';
import { hasBoardRole, verifyPassword, hashToken } from '../../src/utils/crypto.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let signupUser;
let loginUser;
let createShareLink;
let requireAuth;
let requireBoardRole;
const runPrefix = makeTestRunPrefix('authcore');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ signupUser, loginUser } = await import('../../src/modules/authentication/auth.service.js'));
    ({ createShareLink } = await import('../../src/modules/sharing/share.service.js'));
    ({ requireAuth, requireBoardRole } = await import('../../src/middleware/auth.middleware.js'));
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

describe('Auth & RBAC Core — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_AUTH_001 | User passwords are hashed with a unique salt in MySQL and verified on login', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const password = 'MirroPass!2026';
    const email1 = `${runPrefix}_p1@example.test`;
    const email2 = `${runPrefix}_p2@example.test`;
    const createdIds = [];
    try {
      const s1 = await signupUser({ name: 'Hash One', email: email1, password });
      const s2 = await signupUser({ name: 'Hash Two', email: email2, password });
      assert.equal(s1.status, 201);
      assert.equal(s2.status, 201);
      createdIds.push(s1.body.user.id, s2.body.user.id);

      const [rows] = await db.pool.execute(
        'SELECT email, password_hash FROM users WHERE id IN (?, ?)',
        [s1.body.user.id, s2.body.user.id],
      );
      assert.equal(rows.length, 2);
      const h1 = rows.find((r) => r.email === email1).password_hash;
      const h2 = rows.find((r) => r.email === email2).password_hash;

      assert.match(h1, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
      assert.match(h2, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
      assert.equal(h1.includes(password), false);
      const [salt1, key1] = h1.split(':');
      const [salt2, key2] = h2.split(':');
      assert.notEqual(salt1, salt2);
      assert.notEqual(key1, key2);
      assert.equal(await verifyPassword(password, h1), true);
      assert.equal(await verifyPassword(password, h2), true);

      const loginOk = await loginUser({ email: email1, password });
      assert.equal(loginOk.status, 200);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: createdIds });
    }
  });

  test('TC_AUTH_002 | Wrong, empty, or corrupted DB password hashes are always rejected on login', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const email = `${runPrefix}_badhash@example.test`;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix, email, password: 'CorrectPass!' });
    try {
      const wrongLogin = await loginUser({ email, password: 'WrongPass!' });
      assert.equal(wrongLogin.status, 401);

      for (const badStoredHash of ['no-colon-hash', 'abc:deadbeef', '']) {
        await db.pool.execute('UPDATE users SET password_hash = ? WHERE id = ?', [badStoredHash, user.id]);
        const res = await loginUser({ email, password: 'CorrectPass!' });
        assert.equal(res.status, 401, `Should reject corrupted stored hash: "${badStoredHash}"`);
      }
      assert.equal(await verifyPassword('CorrectPass!', null), false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('TC_AUTH_003 | Every login session persists a unique SHA-256 token hash in MySQL sessions', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const email = `${runPrefix}_sess@example.test`;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix, email, password: 'SessionPass!123' });
    try {
      const l1 = await loginUser({ email, password: 'SessionPass!123' });
      const l2 = await loginUser({ email, password: 'SessionPass!123' });
      assert.equal(l1.status, 200);
      assert.equal(l2.status, 200);
      assert.notEqual(l1.body.token, l2.body.token);
      assert.ok(l1.body.token.length >= 40);

      const d1 = hashToken(l1.body.token);
      const d2 = hashToken(l2.body.token);
      assert.match(d1, /^[a-f0-9]{64}$/);
      assert.notEqual(d1, d2);

      const [rows] = await db.pool.execute(
        'SELECT token_hash, user_id, expires_at FROM sessions WHERE token_hash IN (?, ?)',
        [d1, d2],
      );
      assert.equal(rows.length, 2);
      assert.ok(rows.every((r) => r.user_id === user.id && Number(r.expires_at) > Date.now()));
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('TC_AUTH_004 | Authorization header extraction enforces valid Bearer format against live sessions', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      for (const badHeader of [`Basic ${user.token}`, 'Bearer ', '', undefined]) {
        const res = createMockRes();
        const next = createMockNext();
        await requireAuth({ headers: { authorization: badHeader } }, res, next);
        assert.equal(res.statusCode, 401);
        assert.equal(next.called(), false);
      }

      for (const goodHeader of [`Bearer ${user.token}`, `bearer   ${user.token}  `]) {
        const req = { headers: { authorization: goodHeader } };
        const res = createMockRes();
        const next = createMockNext();
        await requireAuth(req, res, next);
        assert.equal(next.called(), true);
        assert.equal(req.user.id, user.id);
      }
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('TC_AUTH_005 | Board role hierarchy (Owner > Editor > Commenter > Viewer) is enforced from MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const editor = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const commenter = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: editor.id, role: 'editor', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: commenter.id, role: 'commenter', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    try {
      const actors = [
        [owner, ['viewer', 'commenter', 'editor', 'owner']],
        [editor, ['viewer', 'commenter', 'editor']],
        [commenter, ['viewer', 'commenter']],
        [viewer, ['viewer']],
      ];
      for (const [actor, allowed] of actors) {
        for (const required of ['viewer', 'commenter', 'editor', 'owner']) {
          const res = createMockRes();
          const next = createMockNext();
          await requireBoardRole(required)({ params: { boardId }, user: { id: actor.id } }, res, next);
          const expectAllow = allowed.includes(required);
          assert.equal(next.called(), expectAllow, `${actor.id} -> ${required}`);
          if (!expectAllow) assert.equal(res.statusCode, 403);
        }
      }
      assert.equal(hasBoardRole('superadmin', 'viewer'), false);
      assert.equal(hasBoardRole('owner', 'godmode'), false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, {
        userIds: [owner.id, editor.id, commenter.id, viewer.id],
        boardIds: [boardId],
        workspaceIds: [wsId],
      });
    }
  });

  test('TC_AUTH_006 | Share links cannot grant Owner access and MySQL ENUM blocks owner link rows', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      const blocked = await createShareLink(boardId, owner.id, { role: 'owner', expiresInDays: 7 });
      assert.equal(blocked.status, 400);

      await assert.rejects(
        () => db.pool.execute(
          'INSERT INTO share_links (token, board_id, role, created_by) VALUES (?, ?, ?, ?)',
          [`bad_${runPrefix}`, boardId, 'owner', owner.id],
        ),
      );

      for (const role of ['viewer', 'commenter', 'editor']) {
        const created = await createShareLink(boardId, owner.id, { role, expiresInDays: 7 });
        assert.equal(created.status, 201);
        const [rows] = await db.pool.execute('SELECT role FROM share_links WHERE token = ?', [created.body.shareLink.token]);
        assert.equal(rows[0].role, role);
      }
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_AUTH_007 | Protected actions block signed-out requests and revoked MySQL sessions (401 Unauthorized)', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      const resNoHdr = createMockRes();
      const nextNoHdr = createMockNext();
      await requireAuth({ headers: {} }, resNoHdr, nextNoHdr);
      assert.equal(resNoHdr.statusCode, 401);
      assert.equal(nextNoHdr.called(), false);
      assert.equal(resNoHdr.body.error, 'Authentication required');

      await db.pool.execute('DELETE FROM sessions WHERE token_hash = ?', [user.tokenHash]);
      const resRevoked = createMockRes();
      const nextRevoked = createMockNext();
      await requireAuth({ headers: { authorization: `Bearer ${user.token}` } }, resRevoked, nextRevoked);
      assert.equal(resRevoked.statusCode, 401);
      assert.equal(nextRevoked.called(), false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });
});
