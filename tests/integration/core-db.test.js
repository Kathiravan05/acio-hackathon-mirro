/**
 * Real-MySQL Integration Suite: Core Whiteboard & Helper Checks (01–21, replacing standalone tests/unit.test.js).
 * Every check reads/writes real MySQL rows (`users`, `sessions`, `boards`, `board_members`,
 * `share_links`, `templates`, `board_objects`, `activity_logs`).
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
  seedBoardObject,
} from '../setup/test-db.js';
import { createMockRes, createMockNext } from '../setup/test-setup.js';
import { verifyPassword, hashToken } from '../../src/utils/crypto.js';
import { parseJsonArray, stepFontSize } from '../../src/utils/validation.js';
import {
  getObjectBounds,
  getLayerTier,
  computeLayerOrder,
  getObjectsInFrontToBackOrder,
  findHiddenObjectGroups,
  findHiddenObjectIds,
  computeMirrorUpdates,
} from '../../src/utils/board-geometry.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let signupUser;
let loginUser;
let createBoard;
let createShareLink;
let createBoardObject;
let updateBoardObject;
let batchMutateBoardObjects;
let getBoardObjects;
let requireAuth;
let requireBoardRole;
const runPrefix = makeTestRunPrefix('coredb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ signupUser, loginUser } = await import('../../src/modules/authentication/auth.service.js'));
    ({ createBoard } = await import('../../src/modules/boards/board.service.js'));
    ({ createShareLink } = await import('../../src/modules/sharing/share.service.js'));
    ({ createBoardObject, updateBoardObject, batchMutateBoardObjects, getBoardObjects } = await import('../../src/modules/objects/object.service.js'));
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

async function withBoard(fn) {
  const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
  const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
  try {
    await fn({ owner, boardId, wsId });
  } finally {
    await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
  }
}

describe('Core Whiteboard & Helper Checks — Real MySQL Integration (Zero Mocks)', () => {
  test('01. Board roles follow owner > editor > commenter > viewer permissions', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix });
      const commenter = await seedUserWithSession(db.pool, { prefix: runPrefix });
      const editor = await seedUserWithSession(db.pool, { prefix: runPrefix });
      await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
      await seedBoardMember(db.pool, { boardId, userId: commenter.id, role: 'commenter', invitedBy: owner.id });
      await seedBoardMember(db.pool, { boardId, userId: editor.id, role: 'editor', invitedBy: owner.id });
      try {
        const resV = createMockRes();
        await requireBoardRole('commenter')({ params: { boardId }, user: { id: viewer.id } }, resV, createMockNext());
        assert.equal(resV.statusCode, 403);
        const nextC = createMockNext();
        await requireBoardRole('commenter')({ params: { boardId }, user: { id: commenter.id } }, createMockRes(), nextC);
        assert.equal(nextC.called(), true);
        const resC = createMockRes();
        await requireBoardRole('editor')({ params: { boardId }, user: { id: commenter.id } }, resC, createMockNext());
        assert.equal(resC.statusCode, 403);
        const nextE = createMockNext();
        await requireBoardRole('editor')({ params: { boardId }, user: { id: editor.id } }, createMockRes(), nextE);
        assert.equal(nextE.called(), true);
        const nextO = createMockNext();
        await requireBoardRole('owner')({ params: { boardId }, user: { id: owner.id } }, createMockRes(), nextO);
        assert.equal(nextO.called(), true);
      } finally {
        await cleanupTestUsersAndBoards(db.pool, { userIds: [viewer.id, commenter.id, editor.id] });
      }
    });
  });

  test('02. Invite links can grant viewer/commenter/editor access, never board owner', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      assert.equal((await createShareLink(boardId, owner.id, { role: 'owner' })).status, 400);
      for (const role of ['viewer', 'commenter', 'editor']) {
        const created = await createShareLink(boardId, owner.id, { role });
        assert.equal(created.status, 201);
        const [rows] = await db.pool.execute('SELECT role FROM share_links WHERE token = ?', [created.body.shareLink.token]);
        assert.equal(rows[0].role, role);
      }
    });
  });

  test('03. Only the 7 supported whiteboard item types are allowed (unsafe types blocked)', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const required = ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame'];
      for (const type of required) {
        assert.equal((await createBoardObject(boardId, owner.id, { type })).status, 201);
      }
      assert.equal((await createBoardObject(boardId, owner.id, { type: 'script' })).status, 400);
      const [rows] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(Number(rows[0].cnt), 7);
    });
  });

  test('04. Only the 5 supported font styles are allowed', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      for (const fontFamily of ['sans', 'serif', 'mono', 'rounded', 'hand']) {
        assert.equal((await createBoardObject(boardId, owner.id, { type: 'sticky', fontFamily })).status, 201);
      }
      assert.equal((await createBoardObject(boardId, owner.id, { type: 'sticky', fontFamily: 'papyrus' })).status, 400);
    });
  });

  test('05. Every new board and item gets its own unique ID', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId, wsId }) => {
      const b2 = await createBoard(owner.id, { name: 'Second Board', workspaceId: wsId });
      assert.notEqual(b2.body.board.id, boardId);
      const o1 = await createBoardObject(boardId, owner.id, { type: 'sticky' });
      const o2 = await createBoardObject(boardId, owner.id, { type: 'sticky' });
      assert.notEqual(o1.body.id, o2.body.id);
      await db.pool.execute('DELETE FROM boards WHERE id = ?', [b2.body.board.id]);
    });
  });

  test('06. Login session tokens are unique and securely hashed before saving', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const email = `${runPrefix}_tok@example.test`;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix, email, password: 'PassWord!234' });
    try {
      const l1 = await loginUser({ email, password: 'PassWord!234' });
      const l2 = await loginUser({ email, password: 'PassWord!234' });
      assert.notEqual(l1.body.token, l2.body.token);
      const [rows] = await db.pool.execute(
        'SELECT token_hash FROM sessions WHERE token_hash IN (?, ?)',
        [hashToken(l1.body.token), hashToken(l2.body.token)],
      );
      assert.equal(rows.length, 2);
      assert.ok(rows.every((r) => /^[a-f0-9]{64}$/.test(r.token_hash)));
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('07. User passwords are hashed safely in MySQL and wrong passwords are rejected', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const e1 = `${runPrefix}_pw1@example.test`;
    const e2 = `${runPrefix}_pw2@example.test`;
    const s1 = await signupUser({ name: 'P1', email: e1, password: 'secret-pass-123' });
    const s2 = await signupUser({ name: 'P2', email: e2, password: 'secret-pass-123' });
    try {
      const [rows] = await db.pool.execute(
        'SELECT email, password_hash FROM users WHERE id IN (?, ?)',
        [s1.body.user.id, s2.body.user.id],
      );
      const h1 = rows.find((r) => r.email === e1).password_hash;
      const h2 = rows.find((r) => r.email === e2).password_hash;
      assert.notEqual(h1, h2);
      assert.match(h1, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
      assert.equal(await verifyPassword('secret-pass-123', h1), true);
      assert.equal((await loginUser({ email: e1, password: 'wrong-password' })).status, 401);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [s1.body.user.id, s2.body.user.id] });
    }
  });

  test('08. Login authorization header extracts the session token safely', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const user = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      const req = { headers: { authorization: `bearer   ${user.token}  ` } };
      const next = createMockNext();
      await requireAuth(req, createMockRes(), next);
      assert.equal(next.called(), true);
      assert.equal(req.user.id, user.id);

      const resBad = createMockRes();
      await requireAuth({ headers: { authorization: `Basic ${user.token}` } }, resBad, createMockNext());
      assert.equal(resBad.statusCode, 401);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [user.id] });
    }
  });

  test('09. Saved board templates load cleanly from both string and JSON formats', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const [rows] = await db.pool.execute('SELECT objects_json FROM templates WHERE is_active = 1');
    assert.equal(rows.length, 3);
    for (const r of rows) {
      assert.ok(parseJsonArray(r.objects_json).length >= 3);
    }
  });

  test('10. Canvas positions support negative coordinates and stay within safe bounds', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const a = await createBoardObject(boardId, owner.id, { type: 'sticky', x: -450, y: 123.7 });
      const b = await createBoardObject(boardId, owner.id, { type: 'sticky', x: 999999, y: -999999 });
      const [rows] = await db.pool.execute('SELECT id, x, y FROM board_objects WHERE board_id = ?', [boardId]);
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      assert.equal(byId[a.body.id].x, -450);
      assert.equal(byId[a.body.id].y, 124);
      assert.equal(byId[b.body.id].x, 100000);
      assert.equal(byId[b.body.id].y, -100000);
    });
  });

  test('11. New blank boards receive a readable "Untitled - date/time" default title', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      const created = await createBoard(owner.id, { name: '' });
      const [rows] = await db.pool.execute('SELECT name FROM boards WHERE id = ?', [created.body.board.id]);
      assert.match(rows[0].name, /^Untitled - /);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id] });
    }
  });

  test('12. Long note text is trimmed cleanly for activity log previews', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await createBoardObject(boardId, owner.id, { type: 'sticky', text: `  hello\n   world  ${'a'.repeat(100)}` });
      const [rows] = await db.pool.execute(
        "SELECT details FROM activity_logs WHERE board_id = ? AND action = 'object.added'",
        [boardId],
      );
      assert.ok(rows[0].details.includes('hello world'));
      assert.ok(rows[0].details.includes('…'));
    });
  });

  test('13. All 7 whiteboard shape types have complete default sizes and styles', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      for (const type of ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame']) {
        assert.equal((await createBoardObject(boardId, owner.id, { type })).status, 201);
      }
      const objs = await getBoardObjects(boardId);
      assert.equal(objs.length, 7);
      assert.equal(objs.find((o) => o.type === 'sticky').isBold, false);
      assert.equal(objs.find((o) => o.type === 'rect').isBold, true);
      assert.equal(objs.find((o) => o.type === 'text').isBold, true);
    });
  });

  test('14. Shape sizes stay within safe limits while arrows can point in any direction', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const s = await createBoardObject(boardId, owner.id, { type: 'sticky', w: 10, h: 10 });
      const f = await createBoardObject(boardId, owner.id, { type: 'frame', w: 50, h: 50 });
      const c = await createBoardObject(boardId, owner.id, { type: 'connector', w: -240, h: -80 });
      const byId = Object.fromEntries((await getBoardObjects(boardId)).map((o) => [o.id, o]));
      assert.deepEqual({ w: byId[s.body.id].w, h: byId[s.body.id].h }, { w: 60, h: 40 });
      assert.deepEqual({ w: byId[f.body.id].w, h: byId[f.body.id].h }, { w: 120, h: 80 });
      assert.deepEqual({ w: byId[c.body.id].w, h: byId[c.body.id].h }, { w: -240, h: -80 });
    });
  });

  test('15. Rotation angles, font names, font sizes, and color codes reject invalid values', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const ok = await createBoardObject(boardId, owner.id, {
        type: 'rect', rotation: -45, fontFamily: 'SERIF', fontSize: 200, color: 'javascript:alert(1)',
      });
      assert.equal(ok.status, 201);
      assert.equal((await createBoardObject(boardId, owner.id, { type: 'rect', fontFamily: 'unknown' })).status, 400);
      const [row] = await db.pool.execute(
        'SELECT rotation, font_family, font_size, color FROM board_objects WHERE id = ?',
        [ok.body.id],
      );
      assert.equal(row[0].rotation, 315);
      assert.equal(row[0].font_family, 'serif');
      assert.equal(row[0].font_size, 96);
      assert.equal(row[0].color.startsWith('#'), true);
    });
  });

  test('16. Bounding boxes calculate accurately for normal, rotated, and arrow items', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'u16_r', type: 'rect', x: 100, y: 50, w: 200, h: 120 });
      await seedBoardObject(db.pool, boardId, { id: 'u16_c', type: 'connector', x: 400, y: 200, w: -180, h: -60 });
      await seedBoardObject(db.pool, boardId, { id: 'u16_rot', type: 'rect', x: 100, y: 100, w: 200, h: 100, rotation: 90 });
      const byId = Object.fromEntries((await getBoardObjects(boardId)).map((o) => [o.id, o]));
      assert.deepEqual(getObjectBounds(byId.u16_r), { minX: 100, minY: 50, maxX: 300, maxY: 170 });
      assert.deepEqual(getObjectBounds(byId.u16_c), { minX: 220, minY: 140, maxX: 400, maxY: 200 });
      assert.deepEqual(getObjectBounds(byId.u16_rot), { minX: 150, minY: 50, maxX: 250, maxY: 250 });
    });
  });

  test('17. Font size +/- buttons, text highlights, and boolean flags update cleanly', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const created = await createBoardObject(boardId, owner.id, {
        type: 'sticky', fontSize: 0, bgColor: '#1e293b', isBold: '1', isItalic: '0',
      });
      await updateBoardObject(boardId, created.body.id, owner.id, {
        fontSize: stepFontSize(0, 'sticky', 2),
        bgColor: 'javascript:alert(1)',
      });
      const loaded = (await getBoardObjects(boardId)).find((o) => o.id === created.body.id);
      assert.equal(loaded.fontSize, 16);
      assert.equal(loaded.bgColor, '');
      assert.equal(loaded.isBold, true);
      assert.equal(loaded.isItalic, false);
    });
  });

  test('18. Layer order buttons move items forward, to front, backward, and to back', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'u18_m', type: 'ellipse', zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'u18_s', type: 'rect', zIndex: 1 });
      await seedBoardObject(db.pool, boardId, { id: 'u18_b', type: 'rect', zIndex: 2 });
      assert.equal(getLayerTier({ type: 'frame' }), 'frame');
      const updates = computeLayerOrder(await getBoardObjects(boardId), ['u18_b'], 'back');
      await batchMutateBoardObjects(boardId, owner.id, { updates });
      const [rows] = await db.pool.execute('SELECT id, z_index FROM board_objects WHERE board_id = ? ORDER BY z_index', [boardId]);
      assert.deepEqual(rows.map((r) => r.id), ['u18_b', 'u18_m', 'u18_s']);
    });
  });

  test('19. Flipping (mirroring) horizontally or vertically works for shapes, arrows, and frames with items inside', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'u19_f', type: 'frame', x: 100, y: 100, w: 400, h: 300 });
      await seedBoardObject(db.pool, boardId, { id: 'u19_a', type: 'rect', x: 120, y: 150, w: 80, h: 60 });
      await seedBoardObject(db.pool, boardId, { id: 'u19_c', type: 'connector', x: 200, y: 180, w: 180, h: 40 });
      const fx = computeMirrorUpdates(await getBoardObjects(boardId), ['u19_f'], 'x');
      await batchMutateBoardObjects(boardId, owner.id, { updates: fx });
      const byId = Object.fromEntries((await getBoardObjects(boardId)).map((o) => [o.id, o]));
      assert.equal(byId.u19_f.flipX, true);
      assert.equal(byId.u19_a.x, 400);
      assert.equal(byId.u19_c.w, -180);
    });
  });

  test('20. Hidden-layer detector finds items buried completely under larger shapes', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'u20_s', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'u20_b', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 });
      await seedBoardObject(db.pool, boardId, { id: 'u20_fr', type: 'frame', x: 50, y: 50, w: 400, h: 400, zIndex: 10 });
      const objs = await getBoardObjects(boardId);
      assert.deepEqual(getObjectsInFrontToBackOrder(objs).map((o) => o.id), ['u20_b', 'u20_s', 'u20_fr']);
      assert.equal(findHiddenObjectIds(objs).has('u20_s'), true);
      assert.deepEqual(findHiddenObjectGroups(objs), [{ covererId: 'u20_b', hiddenIds: ['u20_s'] }]);
      await batchMutateBoardObjects(boardId, owner.id, { updates: [{ id: 'u20_s', zIndex: 5 }] });
      assert.equal(findHiddenObjectIds(await getBoardObjects(boardId)).size, 0);
    });
  });

  test('21. Horizontal and vertical text alignment settings reject invalid values', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const ok = await createBoardObject(boardId, owner.id, { type: 'sticky', textAlign: 'RIGHT', textVAlign: 'middle' });
      assert.equal(ok.status, 201);
      assert.equal((await createBoardObject(boardId, owner.id, { type: 'sticky', textAlign: 'justify' })).status, 400);
      assert.equal((await createBoardObject(boardId, owner.id, { type: 'sticky', textVAlign: 'baseline' })).status, 400);
      const [row] = await db.pool.execute('SELECT text_align, text_valign FROM board_objects WHERE id = ?', [ok.body.id]);
      assert.equal(row[0].text_align, 'right');
      assert.equal(row[0].text_valign, 'middle');
    });
  });
});
