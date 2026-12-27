/**
 * Real-MySQL Integration Suite: Authentication & Board Permission Middleware (TC_AUTH_008–015).
 * Executes actual `requireAuth` and `requireBoardRole` middleware directly against real MySQL rows.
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
  seedBoardMember,
} from '../setup/test-db.js';
import { createMockRes, createMockNext } from '../setup/test-setup.js';
import { hasBoardRole, verifyPassword } from '../../src/utils/crypto.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let requireAuth;
let requireBoardRole;
let appPool;
const runPrefix = makeTestRunPrefix('authdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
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

describe('Auth & RBAC Middleware — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_AUTH_008 | Unknown or expired login sessions are blocked automatically', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const expired = await seedUserWithSession(db.pool, { prefix: runPrefix, expiresOffsetMs: -60_000 });
    try {
      // Unknown token -> 401
      const resUnknown = createMockRes();
      const nextUnknown = createMockNext();
      await requireAuth({ headers: { authorization: 'Bearer tok_does_not_exist_999' } }, resUnknown, nextUnknown);
      assert.equal(resUnknown.statusCode, 401);
      assert.equal(nextUnknown.called(), false);

      // Expired real DB session row (expires_at < Date.now()) -> 401
      const resExpired = createMockRes();
      const nextExpired = createMockNext();
      await requireAuth({ headers: { authorization: `Bearer ${expired.token}` } }, resExpired, nextExpired);
      assert.equal(resExpired.statusCode, 401);
      assert.equal(nextExpired.called(), false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [expired.id] });
    }
  });

  test('TC_AUTH_009 | Valid login sessions recognize the user and allow access', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Valid Auth User', color: '#16A34A' });
    try {
      const req = { headers: { authorization: `Bearer ${user.token}` } };
      const res = createMockRes();
      const next = createMockNext();
      await requireAuth(req, res, next);
      assert.equal(next.called(), true);
      assert.equal(req.user.id, user.id);
      assert.equal(req.user.email, user.email);
      assert.equal(req.tokenHash, user.tokenHash);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('TC_AUTH_010 | Authentication handles database connection outages safely without crashing', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const origExecute = appPool.execute.bind(appPool);
    const origError = console.error;
    try {
      console.error = () => {};
      // Fault injection: simulate real mysql2 connection failure on this single call
      appPool.execute = async () => {
        const err = new Error('connect ECONNREFUSED 127.0.0.1:3306');
        err.code = 'ECONNREFUSED';
        throw err;
      };
      const res = createMockRes();
      const next = createMockNext();
      await requireAuth({ headers: { authorization: `Bearer ${user.token}` } }, res, next);
      assert.equal(res.statusCode, 500);
      assert.equal(next.called(), false);
      assert.equal(res.body.error, 'Auth check failed');
    } finally {
      appPool.execute = origExecute;
      console.error = origError;
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('TC_AUTH_011 | Non-members are blocked from opening private boards (403 Forbidden)', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Owner' });
    const outsider = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Outsider' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      const req = { params: { boardId }, user: { id: outsider.id } };
      const res = createMockRes();
      const next = createMockNext();
      await requireBoardRole('viewer')(req, res, next);
      assert.equal(res.statusCode, 403);
      assert.equal(next.called(), false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, outsider.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_AUTH_012 | Viewers and commenters are blocked from editing board items', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const commenter = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: commenter.id, role: 'commenter', invitedBy: owner.id });
    try {
      for (const actor of [viewer, commenter]) {
        const res = createMockRes();
        const next = createMockNext();
        await requireBoardRole('editor')({ params: { boardId }, user: { id: actor.id } }, res, next);
        assert.equal(res.statusCode, 403);
        assert.equal(next.called(), false);
      }
      // Commenter IS allowed on commenter-tier actions
      const reqOk = { params: { boardId }, user: { id: commenter.id } };
      const resOk = createMockRes();
      const nextOk = createMockNext();
      await requireBoardRole('commenter')(reqOk, resOk, nextOk);
      assert.equal(nextOk.called(), true);
      assert.equal(reqOk.boardRole, 'commenter');
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, viewer.id, commenter.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_AUTH_013 | Board owners can perform all editing actions', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      for (const minRole of ['viewer', 'commenter', 'editor', 'owner']) {
        const req = { params: { boardId }, user: { id: owner.id } };
        const res = createMockRes();
        const next = createMockNext();
        await requireBoardRole(minRole)(req, res, next);
        assert.equal(next.called(), true);
        assert.equal(req.boardRole, 'owner');
      }
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_AUTH_014 | Permission checks handle database outages safely without crashing', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const origExecute = appPool.execute.bind(appPool);
    const origError = console.error;
    try {
      console.error = () => {};
      appPool.execute = async () => {
        const err = new Error('PROTOCOL_CONNECTION_LOST');
        err.code = 'PROTOCOL_CONNECTION_LOST';
        throw err;
      };
      const res = createMockRes();
      const next = createMockNext();
      await requireBoardRole('viewer')({ params: { boardId: 'brd_any' }, user: { id: 'u_any' } }, res, next);
      assert.equal(res.statusCode, 500);
      assert.equal(next.called(), false);
      assert.equal(res.body.error, 'Permission check failed');
    } finally {
      appPool.execute = origExecute;
      console.error = origError;
    }
  });

  test('TC_AUTH_015 | Edge guards handle unknown role comparisons, key length mismatch, and missing boardId param', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      assert.equal(hasBoardRole('unknown', 'viewer'), false);
      assert.equal(hasBoardRole('owner', 'unknown'), false);
      assert.equal(await verifyPassword('abc', '0011:2233'), false);

      const res = createMockRes();
      const next = createMockNext();
      await requireBoardRole('viewer')({ params: {}, user: { id: user.id } }, res, next);
      assert.equal(res.statusCode, 403);
      assert.equal(next.called(), false);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });
});
