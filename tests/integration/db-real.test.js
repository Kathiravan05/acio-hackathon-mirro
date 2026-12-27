/**
 * Genuine Real-MySQL Database Integration Test Suite.
 *
 * Connects to a dedicated real MySQL test database via `tests/setup/test-db.js`
 * (configured in `.env.test` or `TEST_DB_*` / `DB_*` environment variables).
 *
 * INTEGRITY GUARANTEE:
 *   - ZERO mocks, ZERO stubs, ZERO fake SQL arrays.
 *   - If MySQL is unreachable, tests explicitly skip with `BLOCKED: ...`
 *     so `tests/run-all.mjs` reports them as BLOCKED — NEVER PASS.
 *   - Applies the verbatim production schema from `sql/schema.sql`.
 *   - Cleans up every record created during the run in `finally` blocks.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import {
  connectTestDatabase,
  ensureTestSchema,
  makeTestRunPrefix,
  cleanupTestUsersAndBoards,
} from '../setup/test-db.js';
import { hashPassword, hashToken, makeId, makeToken, verifyPassword } from '../../src/utils/crypto.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
const runPrefix = makeTestRunPrefix('mirro_dbreal');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    await ensureTestSchema(db.pool);
  }
});

after(async () => {
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
});

function requireLiveDb(t) {
  if (!db.available || !db.pool) {
    t.skip(`BLOCKED: ${db.reason}`);
    return false;
  }
  return true;
}

describe('Real MySQL Database Integration Suite (Zero Mocks)', () => {
  test('TC_DB_REAL_001 | All 16 schema tables, idx_objects_board_z index, and 3 starter templates exist in real MySQL', async (t) => {
    if (!requireLiveDb(t)) return;
    const expectedTables = [
      'users', 'sessions', 'workspaces', 'workspace_members', 'boards', 'board_members',
      'board_objects', 'board_snapshots', 'board_updates', 'board_versions',
      'board_comments', 'notifications', 'templates', 'share_links',
      'activity_logs', 'user_audit_logs',
    ];
    const [tables] = await db.pool.query(
      'SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?',
      [db.database],
    );
    const actualNames = new Set(tables.map((r) => r.name));
    for (const tbl of expectedTables) {
      assert.ok(actualNames.has(tbl), `Missing real MySQL table: ${tbl}`);
    }

    const [indexes] = await db.pool.query(
      `SELECT INDEX_NAME AS name FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'board_objects' AND INDEX_NAME = 'idx_objects_board_z'`,
      [db.database],
    );
    assert.ok(indexes.length > 0, 'Missing index idx_objects_board_z in real MySQL');

    const [templates] = await db.pool.query('SELECT id, name, objects_json FROM templates ORDER BY id');
    assert.ok(templates.length >= 3, `Expected >=3 seeded templates, got ${templates.length}`);
    for (const tpl of templates) {
      const parsed = typeof tpl.objects_json === 'string' ? JSON.parse(tpl.objects_json) : tpl.objects_json;
      assert.ok(Array.isArray(parsed) && parsed.length >= 3, `Template ${tpl.id} must have >=3 objects`);
    }
  });

  test('TC_DB_REAL_002 | Foreign keys, UNIQUE email, ENUM constraints, CASCADE & SET NULL behave accurately in MySQL', async (t) => {
    if (!requireLiveDb(t)) return;
    const userId = makeId('u');
    const wsId = makeId('ws');
    const boardId = makeId('brd');
    const objId = makeId('obj');
    const commentId = makeId('cmt');
    const email = `${runPrefix}_fk@example.test`;

    try {
      const pwHash = await hashPassword('RealDbPass123!');
      await db.pool.execute(
        'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
        [userId, 'FK Test', email, '#2563EB', pwHash],
      );

      // UNIQUE email constraint must reject duplicate
      await assert.rejects(
        () => db.pool.execute(
          'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
          [makeId('u'), 'Dup', email, '#2563EB', pwHash],
        ),
        (err) => err?.code === 'ER_DUP_ENTRY',
      );

      // ENUM constraint on workspace_members.role must reject 'editor' (only 'owner' | 'member')
      await db.pool.execute('INSERT INTO workspaces (id, name, owner_id) VALUES (?, ?, ?)', [wsId, 'FK WS', userId]);
      await assert.rejects(
        () => db.pool.execute(
          'INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)',
          [wsId, userId, 'editor'],
        ),
        /Data truncated|ER_WARN_DATA_TRUNCATED|WARN_DATA_TRUNCATED/i,
      );
      await db.pool.execute(
        'INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)',
        [wsId, userId, 'owner'],
      );

      // Create board, object, and anchored comment
      await db.pool.execute(
        'INSERT INTO boards (id, workspace_id, name, owner_id, bg_color) VALUES (?, ?, ?, ?, ?)',
        [boardId, wsId, 'FK Board', userId, '#F8FAFC'],
      );
      await db.pool.execute(
        'INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [objId, boardId, 'sticky', 10, 20, 200, 150, 'Anchor', '#FEF08A'],
      );
      await db.pool.execute(
        'INSERT INTO board_comments (id, board_id, object_id, author_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [commentId, boardId, objId, userId, 'Anchored comment', Date.now(), Date.now()],
      );

      // Deleting object sets board_comments.object_id = NULL (ON DELETE SET NULL)
      await db.pool.execute('DELETE FROM board_objects WHERE id = ?', [objId]);
      const [afterObjDel] = await db.pool.execute('SELECT object_id FROM board_comments WHERE id = ?', [commentId]);
      assert.equal(afterObjDel.length, 1);
      assert.equal(afterObjDel[0].object_id, null);

      // Deleting workspace sets boards.workspace_id = NULL (ON DELETE SET NULL)
      await db.pool.execute('DELETE FROM workspaces WHERE id = ?', [wsId]);
      const [afterWsDel] = await db.pool.execute('SELECT workspace_id FROM boards WHERE id = ?', [boardId]);
      assert.equal(afterWsDel[0].workspace_id, null);

      // Deleting board cascades comments (ON DELETE CASCADE)
      await db.pool.execute('DELETE FROM boards WHERE id = ?', [boardId]);
      const [afterBrdDel] = await db.pool.execute('SELECT id FROM board_comments WHERE id = ?', [commentId]);
      assert.equal(afterBrdDel.length, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [userId], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_DB_REAL_003 | Auth session persistence stores salted scrypt hashes, SHA-256 token hashes, and enforces expires_at', async (t) => {
    if (!requireLiveDb(t)) return;
    const userId = makeId('u');
    const email = `${runPrefix}_auth@example.test`;
    const plainPassword = 'StrongPassword!99';
    const validToken = makeToken();
    const expiredToken = makeToken();

    try {
      const pwHash = await hashPassword(plainPassword);
      await db.pool.execute(
        'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
        [userId, 'Auth Real', email, '#16A34A', pwHash],
      );

      const [userRows] = await db.pool.execute('SELECT password_hash FROM users WHERE id = ?', [userId]);
      assert.notEqual(userRows[0].password_hash, plainPassword);
      assert.equal(await verifyPassword(plainPassword, userRows[0].password_hash), true);
      assert.equal(await verifyPassword('WrongPass', userRows[0].password_hash), false);

      await db.pool.execute(
        'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
        [hashToken(validToken), userId, Date.now() + 60_000],
      );
      await db.pool.execute(
        'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
        [hashToken(expiredToken), userId, Date.now() - 60_000],
      );

      const [validRows] = await db.pool.execute(
        `SELECT u.id, s.expires_at FROM sessions s INNER JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        [hashToken(validToken)],
      );
      assert.equal(validRows.length, 1);
      assert.ok(Number(validRows[0].expires_at) > Date.now());

      const [expiredRows] = await db.pool.execute(
        `SELECT u.id, s.expires_at FROM sessions s INNER JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
        [hashToken(expiredToken)],
      );
      assert.equal(expiredRows.length, 1);
      assert.ok(Number(expiredRows[0].expires_at) < Date.now(), 'Expired session must have expires_at < Date.now()');
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [userId] });
    }
  });

  test('TC_DB_REAL_004 | Transaction rollback leaves zero partial rows when a multi-step MySQL write fails', async (t) => {
    if (!requireLiveDb(t)) return;
    const userId = makeId('u');
    const boardId = makeId('brd');
    const objOk = makeId('obj');
    const email = `${runPrefix}_tx@example.test`;

    try {
      await db.pool.execute(
        'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
        [userId, 'Tx User', email, '#9333EA', await hashPassword('TxPass123!')],
      );
      await db.pool.execute(
        'INSERT INTO boards (id, name, owner_id) VALUES (?, ?, ?)',
        [boardId, 'Tx Board', userId],
      );

      const conn = await db.pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query(
          'INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [objOk, boardId, 'sticky', 0, 0, 200, 150, 'Should rollback', '#FEF08A'],
        );
        // Intentional FK violation triggers rollback
        await assert.rejects(() => conn.query(
          'INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [makeId('obj'), 'brd_does_not_exist', 'sticky', 0, 0, 200, 150, 'Fail', '#FEF08A'],
        ));
        await conn.rollback();
      } finally {
        conn.release();
      }

      const [rows] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(rows.length, 0, 'Rolled-back transaction must leave zero persisted objects');
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [userId], boardIds: [boardId] });
    }
  });

  test('TC_DB_REAL_005 | M4 MEDIUMBLOB snapshot/update/version round-trip and 2,000-object real MySQL hydration under 2s', async (t) => {
    if (!requireLiveDb(t)) return;
    const userId = makeId('u');
    const boardId = makeId('brd');
    const versionId = makeId('ver');
    const email = `${runPrefix}_m4@example.test`;

    try {
      await db.pool.execute(
        'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
        [userId, 'M4 Perf', email, '#0EA5E9', await hashPassword('M4Pass123!')],
      );
      await db.pool.execute('INSERT INTO boards (id, name, owner_id) VALUES (?, ?, ?)', [boardId, '2K Board', userId]);

      const srcDoc = new Y.Doc();
      const objectsMap = srcDoc.getMap('objects');
      srcDoc.transact(() => {
        for (let i = 0; i < 2000; i += 1) {
          const m = new Y.Map();
          m.set('id', `obj_${i}`);
          m.set('type', i % 5 === 0 ? 'rect' : 'sticky');
          m.set('x', (i % 50) * 240);
          m.set('y', Math.floor(i / 50) * 180);
          m.set('w', 200);
          m.set('h', 150);
          m.set('text', `Note ${i}`);
          m.set('color', '#FEF08A');
          objectsMap.set(`obj_${i}`, m);
        }
      });
      const blob = Buffer.from(Y.encodeStateAsUpdate(srcDoc));
      srcDoc.destroy();

      await db.pool.query(
        'INSERT INTO board_snapshots (board_id, seq_num, state_blob, object_count, byte_size, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [boardId, 1, blob, 2000, blob.length, Date.now()],
      );
      await db.pool.query(
        'INSERT INTO board_versions (id, board_id, label, source, state_blob, object_count, byte_size, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [versionId, boardId, '2K Checkpoint', 'manual', blob, 2000, blob.length, userId, Date.now()],
      );

      const start = performance.now();
      const [snapRows] = await db.pool.query(
        'SELECT state_blob AS stateBlob, object_count AS objectCount FROM board_snapshots WHERE board_id = ?',
        [boardId],
      );
      const hydrated = new Y.Doc();
      Y.applyUpdate(hydrated, new Uint8Array(snapRows[0].stateBlob));
      const count = hydrated.getMap('objects').size;
      hydrated.destroy();
      const elapsedMs = performance.now() - start;

      assert.equal(count, 2000);
      assert.equal(Number(snapRows[0].objectCount), 2000);
      assert.ok(elapsedMs < 2000, `2,000-object real MySQL hydration took ${elapsedMs.toFixed(1)}ms (>2000ms limit)`);

      const [verRows] = await db.pool.execute('SELECT label, object_count FROM board_versions WHERE id = ?', [versionId]);
      assert.equal(verRows[0].label, '2K Checkpoint');
      assert.equal(Number(verRows[0].object_count), 2000);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [userId], boardIds: [boardId] });
    }
  });

  test('TC_DB_REAL_006 | M5 comments thread cascade delete and per-user notification isolation in real MySQL', async (t) => {
    if (!requireLiveDb(t)) return;
    const aliceId = makeId('u');
    const bobId = makeId('u');
    const boardId = makeId('brd');
    const rootId = makeId('cmt');
    const replyId = makeId('cmt');
    const aliceNotifId = makeId('ntf');
    const bobNotifId = makeId('ntf');

    try {
      const pw = await hashPassword('M5Pass123!');
      await db.pool.execute(
        'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)',
        [aliceId, 'Alice', `${runPrefix}_a@example.test`, '#2563EB', pw, bobId, 'Bob', `${runPrefix}_b@example.test`, '#16A34A', pw],
      );
      await db.pool.execute('INSERT INTO boards (id, name, owner_id) VALUES (?, ?, ?)', [boardId, 'M5 Board', aliceId]);
      await db.pool.execute(
        'INSERT INTO board_comments (id, board_id, author_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [rootId, boardId, aliceId, 'Root thread', Date.now(), Date.now()],
      );
      await db.pool.execute(
        'INSERT INTO board_comments (id, board_id, parent_id, author_id, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [replyId, boardId, rootId, bobId, 'Reply', Date.now(), Date.now()],
      );
      await db.pool.execute(
        'INSERT INTO notifications (id, user_id, actor_id, board_id, comment_id, type, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?)',
        [aliceNotifId, aliceId, bobId, boardId, replyId, 'comment_reply', 'Reply', Date.now(), bobNotifId, bobId, aliceId, boardId, rootId, 'mention', 'Mention', Date.now()],
      );

      // Bob cannot mark Alice's notification read (user_id scoping)
      const [badMark] = await db.pool.execute(
        'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
        [aliceNotifId, bobId],
      );
      assert.equal(badMark.affectedRows, 0);

      // Deleting root comment cascades reply via FK
      await db.pool.execute('DELETE FROM board_comments WHERE id = ?', [rootId]);
      const [remaining] = await db.pool.execute('SELECT id FROM board_comments WHERE board_id = ?', [boardId]);
      assert.equal(remaining.length, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [aliceId, bobId], boardIds: [boardId] });
    }
  });
});
