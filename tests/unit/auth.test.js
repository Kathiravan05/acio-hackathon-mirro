// Unit & middleware security tests for src/utils/crypto.js (auth/RBAC) and src/middleware/auth.middleware.js (mocked DB pool).
// Run via: npm run test:qa
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOWED_SHARE_ROLES } from '../../src/constants/board.constants.js';
import {
  hasBoardRole,
  makeToken,
  hashToken,
  hashPassword,
  verifyPassword,
  parseBearer,
} from '../../src/utils/crypto.js';
import {
  createMockRes,
  createMockNext,
  mockPoolController,
  registerMockDbHook,
  reportCase,
} from '../setup/test-setup.js';

registerMockDbHook();
const { requireAuth, requireBoardRole } = await import('../../src/middleware/auth.middleware.js');

beforeEach(() => {
  mockPoolController.reset();
});

describe('Authentication & Board Permission Checks', () => {
  test('TC_AUTH_001 | User passwords are encrypted with a unique salt and verified accurately', async () => {
    const h1 = await hashPassword('MirroPass!2026');
    const h2 = await hashPassword('MirroPass!2026');
    const matched = await verifyPassword('MirroPass!2026', h1);

    assert.notEqual(h1, h2);
    assert.equal(h1.length, 161);
    assert.equal(matched, true);
    reportCase('TC_AUTH_001', 'Auth', 'Salted scrypt hashing + matching verification', `hashLen=${h1.length}, uniqueSalt=${h1 !== h2}, matched=${matched}`);
  });

  test('TC_AUTH_002 | Wrong, empty, or corrupted passwords are always rejected', async () => {
    const h = await hashPassword('CorrectPass!');
    const res = {
      wrong: await verifyPassword('WrongPass!', h),
      malformed: await verifyPassword('CorrectPass!', 'no-colon-hash'),
      badLen: await verifyPassword('CorrectPass!', 'abc:deadbeef'),
      empty: await verifyPassword('CorrectPass!', ''),
      nullHash: await verifyPassword('CorrectPass!', null),
    };
    assert.deepEqual(res, { wrong: false, malformed: false, badLen: false, empty: false, nullHash: false });
    reportCase('TC_AUTH_002', 'Auth', 'Reject invalid/malformed/null password hashes', JSON.stringify(res));
  });

  test('TC_AUTH_003 | Every login session generates a unique token and secure hash', () => {
    const t1 = makeToken();
    const t2 = makeToken();
    const digest1 = hashToken(t1);
    const digest2 = hashToken(t1);

    assert.ok(t1.length >= 40);
    assert.notEqual(t1, t2);
    assert.match(digest1, /^[a-f0-9]{64}$/);
    assert.equal(digest1, digest2);
    assert.notEqual(digest1, t1);
    reportCase('TC_AUTH_003', 'Auth', 'Session token entropy & SHA-256 hashing', `len=${t1.length}, unique=${t1 !== t2}, hashLen=${digest1.length}`);
  });

  test('TC_AUTH_004 | Session token extraction accepts valid headers and rejects invalid formats', () => {
    const out = {
      valid: parseBearer('Bearer tok_123'),
      mixedCase: parseBearer('bearer   tok_456  '),
      basic: parseBearer('Basic abc=='),
      emptyBearer: parseBearer('Bearer '),
      empty: parseBearer(''),
      undef: parseBearer(undefined),
    };
    assert.deepEqual(out, {
      valid: 'tok_123',
      mixedCase: 'tok_456',
      basic: null,
      emptyBearer: null,
      empty: null,
      undef: null,
    });
    reportCase('TC_AUTH_004', 'Auth', 'Authorization Bearer header parsing', JSON.stringify(out));
  });

  test('TC_AUTH_005 | Board role hierarchy (Owner > Editor > Commenter > Viewer) blocks unauthorized roles', () => {
    const matrix = {
      ownerOwner: hasBoardRole('owner', 'owner'),
      ownerViewer: hasBoardRole('owner', 'viewer'),
      editorOwner: hasBoardRole('editor', 'owner'),
      editorEditor: hasBoardRole('editor', 'editor'),
      commenterEditor: hasBoardRole('commenter', 'editor'),
      commenterCommenter: hasBoardRole('commenter', 'commenter'),
      viewerCommenter: hasBoardRole('viewer', 'commenter'),
      viewerViewer: hasBoardRole('viewer', 'viewer'),
      invalidRole: hasBoardRole('superadmin', 'viewer'),
      invalidMin: hasBoardRole('owner', 'godmode'),
    };
    assert.deepEqual(matrix, {
      ownerOwner: true,
      ownerViewer: true,
      editorOwner: false,
      editorEditor: true,
      commenterEditor: false,
      commenterCommenter: true,
      viewerCommenter: false,
      viewerViewer: true,
      invalidRole: false,
      invalidMin: false,
    });
    reportCase('TC_AUTH_005', 'RBAC', 'Role rank matrix incl. unknown privilege strings', JSON.stringify(matrix));
  });

  test('TC_AUTH_006 | Share links cannot accidentally give someone Owner access', () => {
    assert.equal(ALLOWED_SHARE_ROLES.has('owner'), false);
    assert.equal(ALLOWED_SHARE_ROLES.has('editor'), true);
    assert.equal(ALLOWED_SHARE_ROLES.has('commenter'), true);
    assert.equal(ALLOWED_SHARE_ROLES.has('viewer'), true);
    reportCase('TC_AUTH_006', 'RBAC', 'Share role allowlist blocks owner escalation', `roles=[${[...ALLOWED_SHARE_ROLES].join(', ')}]`);
  });

  test('TC_AUTH_007 | Protected actions block signed-out requests (401 Unauthorized)', async () => {
    const req = { headers: {} };
    const res = createMockRes();
    const next = createMockNext();
    await requireAuth(req, res, next);
    assert.equal(res.statusCode, 401);
    assert.equal(next.called(), false);
    assert.equal(res.body.error, 'Authentication required');
    reportCase('TC_AUTH_007', 'Middleware', 'requireAuth missing header -> 401', `status=${res.statusCode}, error="${res.body.error}"`);
  });

  test('TC_AUTH_008 | Unknown or expired login sessions are blocked automatically', async () => {
    mockPoolController.onExecute(async () => [[], []]);
    const resMissing = createMockRes();
    const nextMissing = createMockNext();
    await requireAuth({ headers: { authorization: 'Bearer bad_tok' } }, resMissing, nextMissing);
    assert.equal(resMissing.statusCode, 401);
    assert.equal(nextMissing.called(), false);

    mockPoolController.onExecute(async () => [[{ id: 'u_1', name: 'A', email: 'a@b.c', color: '#000', expires_at: Date.now() - 1000 }], []]);
    const resExp = createMockRes();
    const nextExp = createMockNext();
    await requireAuth({ headers: { authorization: 'Bearer expired_tok' } }, resExp, nextExp);
    assert.equal(resExp.statusCode, 401);
    assert.equal(nextExp.called(), false);
    reportCase('TC_AUTH_008', 'Middleware', 'requireAuth unknown & expired sessions -> 401', `missing=${resMissing.statusCode}, expired=${resExp.statusCode}`);
  });

  test('TC_AUTH_009 | Valid login sessions recognize the user and allow access', async () => {
    const rawToken = 'valid_session_token_abc';
    let queriedHash = '';
    mockPoolController.onExecute(async (sql, params) => {
      queriedHash = params[0];
      return [[{ id: 'u_42', name: 'Alice', email: 'alice@example.com', color: '#2563EB', expires_at: Date.now() + 60000 }], []];
    });
    const req = { headers: { authorization: `Bearer ${rawToken}` } };
    const res = createMockRes();
    const next = createMockNext();
    await requireAuth(req, res, next);

    assert.equal(next.called(), true);
    assert.equal(queriedHash, hashToken(rawToken));
    assert.notEqual(queriedHash, rawToken);
    assert.deepEqual(req.user, { id: 'u_42', name: 'Alice', email: 'alice@example.com', color: '#2563EB' });
    assert.equal(req.tokenHash, hashToken(rawToken));
    reportCase('TC_AUTH_009', 'Middleware', 'requireAuth valid session queries SHA-256 hash & calls next()', `next=${next.called()}, user=${req.user.id}, hashedQuery=true`);
  });

  test('TC_AUTH_010 | Authentication handles database connection outages safely without crashing', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      mockPoolController.onExecute(async () => {
        throw new Error('DB connection lost');
      });
      const res = createMockRes();
      const next = createMockNext();
      await requireAuth({ headers: { authorization: 'Bearer any_tok' } }, res, next);
      assert.equal(res.statusCode, 500);
      assert.equal(res.body.error, 'Auth check failed');
      assert.equal(next.called(), false);
      reportCase('TC_AUTH_010', 'Middleware', 'requireAuth DB failure -> 500', `status=${res.statusCode}, error="${res.body.error}"`);
    } finally {
      console.error = origErr;
    }
  });

  test('TC_AUTH_011 | Non-members are blocked from opening private boards (403 Forbidden)', async () => {
    mockPoolController.onExecute(async () => [[], []]);
    const mw = requireBoardRole('viewer');
    const req = { params: { boardId: 'b_99' }, user: { id: 'u_outsider' } };
    const res = createMockRes();
    const next = createMockNext();
    await mw(req, res, next);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.error, 'No access to this board');
    assert.equal(next.called(), false);
    reportCase('TC_AUTH_011', 'Middleware', 'requireBoardRole non-member -> 403', `status=${res.statusCode}, error="${res.body.error}"`);
  });

  test('TC_AUTH_012 | Viewers and commenters are blocked from editing board items', async () => {
    mockPoolController.onExecute(async () => [[{ role: 'commenter' }], []]);
    const mw = requireBoardRole('editor');
    const req = { params: { boardId: 'b_1' }, user: { id: 'u_c' } };
    const res = createMockRes();
    const next = createMockNext();
    await mw(req, res, next);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /Requires editor role \(yours is commenter\)/);
    assert.equal(next.called(), false);
    reportCase('TC_AUTH_012', 'Middleware', 'requireBoardRole insufficient role -> 403', `status=${res.statusCode}, error="${res.body.error}"`);
  });

  test('TC_AUTH_013 | Board owners can perform all editing actions', async () => {
    mockPoolController.onExecute(async () => [[{ role: 'owner' }], []]);
    const mw = requireBoardRole('editor');
    const req = { params: { boardId: 'b_1' }, user: { id: 'u_o' } };
    const res = createMockRes();
    const next = createMockNext();
    await mw(req, res, next);
    assert.equal(next.called(), true);
    assert.equal(req.boardRole, 'owner');
    reportCase('TC_AUTH_013', 'Middleware', 'requireBoardRole owner passes editor check', `next=${next.called()}, req.boardRole="${req.boardRole}"`);
  });

  test('TC_AUTH_014 | Permission checks handle database outages safely without crashing', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      mockPoolController.onExecute(async () => {
        throw new Error('Query timeout');
      });
      const mw = requireBoardRole('viewer');
      const res = createMockRes();
      const next = createMockNext();
      await mw({ params: { boardId: 'b_1' }, user: { id: 'u_1' } }, res, next);
      assert.equal(res.statusCode, 500);
      assert.equal(res.body.error, 'Permission check failed');
      assert.equal(next.called(), false);
      reportCase('TC_AUTH_014', 'Middleware', 'requireBoardRole DB failure -> 500', `status=${res.statusCode}, error="${res.body.error}"`);
    } finally {
      console.error = origErr;
    }
  });

  test('TC_AUTH_015 | Edge guards handle unknown role comparisons, key length mismatch, and missing boardId param', async () => {
    assert.equal(hasBoardRole('unknown_role', 'another_unknown'), false);
    assert.equal(await verifyPassword('pw', null), false);
    assert.equal(await verifyPassword('pw', '00112233445566778899aabbccddeeff:deadbeef'), false);

    mockPoolController.onExecute(async () => [[], []]);
    const mw = requireBoardRole('editor');
    const res = createMockRes();
    const next = createMockNext();
    await mw({ params: {}, user: { id: 'u_1' } }, res, next);
    assert.equal(res.statusCode, 403);
    assert.equal(next.called(), false);
    reportCase('TC_AUTH_015', 'Auth + Middleware', 'Unknown roles, scrypt key mismatch & empty boardId fallback', 'mismatch=false, status=403');
  });
});
