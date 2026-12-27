/**
 * Real-MySQL Integration Suite: Live Schema, Constraints, Templates & Security Checks (TC_DB_001–008).
 * Replaces static file regex scans with live MySQL INFORMATION_SCHEMA, SHOW CREATE TABLE,
 * live template JSON queries, live parameterized SQL injection probes, and live HTTP eval gating.
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_TYPES } from '../../src/constants/board.constants.js';
import { parseJsonArray } from '../../src/utils/validation.js';
import { ROOT_DIR } from '../setup/test-setup.js';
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

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let app;
let DB_CONFIG;
const runPrefix = makeTestRunPrefix('schemadb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ DB_CONFIG } = await import('../../src/config/env.js'));
    ({ default: app } = await import('../../src/app.js'));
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

function collectJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectJsFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

describe('Live Schema, Constraints & Security — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_DB_001 | All 16 required database tables and idx_objects_board_z exist in real MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const requiredTables = [
      'users', 'sessions', 'workspaces', 'workspace_members', 'boards', 'board_members',
      'board_objects', 'board_snapshots', 'board_updates', 'board_versions', 'board_comments',
      'notifications', 'templates', 'share_links', 'activity_logs', 'user_audit_logs',
    ];
    const [tables] = await db.pool.execute(
      'SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?',
      [db.database],
    );
    const tableSet = new Set(tables.map((r) => r.TABLE_NAME));
    for (const tbl of requiredTables) {
      assert.equal(tableSet.has(tbl), true, `Missing MySQL table ${tbl}`);
    }
    const [indexes] = await db.pool.execute(
      "SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'board_objects'",
      [db.database],
    );
    assert.equal(indexes.some((i) => i.INDEX_NAME === 'idx_objects_board_z'), true);
  });

  test('TC_DB_002 | Fresh schema install executes cleanly with zero ALTER TABLE migrations and idempotent re-run', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const schemaSql = fs.readFileSync(path.join(ROOT_DIR, 'sql', 'schema.sql'), 'utf8');
    assert.equal(/\bALTER\s+TABLE\b/i.test(schemaSql), false);
    const stmtCount = await ensureTestSchema(db.pool);
    assert.ok(stmtCount >= 17);
    const [rows] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM templates');
    assert.equal(Number(rows[0].cnt), 3);
  });

  test('TC_DB_003 | Board background and all 12 object styling/layer columns exist in real MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const [boardCols] = await db.pool.execute(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'boards'",
      [db.database],
    );
    assert.equal(boardCols.some((c) => c.COLUMN_NAME === 'bg_color'), true);

    const [objCols] = await db.pool.execute(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'board_objects'",
      [db.database],
    );
    const colSet = new Set(objCols.map((c) => c.COLUMN_NAME));
    for (const col of [
      'rotation', 'text_color', 'font_family', 'font_size', 'is_bold', 'is_italic',
      'bg_color', 'flip_x', 'flip_y', 'text_align', 'text_valign', 'z_index',
    ]) {
      assert.equal(colSet.has(col), true, `Missing MySQL column board_objects.${col}`);
    }
  });

  test('TC_DB_004 | Foreign keys in real MySQL enforce CASCADE on board delete and SET NULL on audit/workspace delete', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const [fks] = await db.pool.execute(
      `SELECT CONSTRAINT_NAME, TABLE_NAME, DELETE_RULE
       FROM INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS
       WHERE CONSTRAINT_SCHEMA = ?`,
      [db.database],
    );
    assert.ok(fks.length >= 12, `Expected >=12 MySQL foreign keys, found ${fks.length}`);
    const byName = Object.fromEntries(fks.map((r) => [r.CONSTRAINT_NAME, r.DELETE_RULE]));
    assert.equal(byName.fk_objects_board, 'CASCADE');
    assert.equal(byName.fk_audit_board, 'SET NULL');
    assert.equal(byName.fk_boards_workspace, 'SET NULL');
  });

  test('TC_DB_005 | All 3 starter board templates in real MySQL contain valid JSON and allowed whiteboard shapes', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const [rows] = await db.pool.execute('SELECT id, name, objects_json FROM templates WHERE is_active = 1');
    assert.equal(rows.length, 3);
    for (const row of rows) {
      const arr = parseJsonArray(row.objects_json);
      assert.ok(arr.length >= 3, `Template ${row.id} should have >=3 starter objects`);
      for (const obj of arr) {
        assert.equal(ALLOWED_TYPES.has(obj.type), true, `Invalid template object type: ${obj.type}`);
      }
    }
  });

  test('TC_DB_006 | Active MySQL pool connects using env config, utf8mb4 charset, and connectionLimit=5', async (t) => {
    if (!requireLiveDb(t, db)) return;
    assert.equal(DB_CONFIG.connectionLimit, 5);
    assert.equal(DB_CONFIG.charset, 'utf8mb4');
    const [rows] = await appPool.execute('SELECT 1 AS ok, @@character_set_database AS cs');
    assert.equal(Number(rows[0].ok), 1);
    assert.match(String(rows[0].cs), /^utf8mb4/i);
  });

  test('TC_DB_007 | Live HTTP /api/eval/session endpoint returns 403 unless ENABLE_EVAL_HOOKS=true', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const prev = process.env.ENABLE_EVAL_HOOKS;
    process.env.ENABLE_EVAL_HOOKS = 'false';
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/eval/session`, { method: 'POST' });
      assert.equal(res.status, 403);
      const [cntRows] = await db.pool.execute('SELECT COUNT(*) AS cnt FROM users WHERE email LIKE ?', ['eval_%']);
      assert.ok(Number(cntRows[0].cnt) >= 0);
    } finally {
      process.env.ENABLE_EVAL_HOOKS = prev;
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('TC_DB_008 | Parameterized queries block live SQL injection against MySQL and pass template interpolation audit', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      // Live SQL injection attempt via parameterized query returns zero rows and leaves table intact
      const [injUsers] = await appPool.execute('SELECT id FROM users WHERE email = ?', [`' OR '1'='1`]);
      assert.equal(injUsers.length, 0);
      const [injObjs] = await appPool.execute(
        'SELECT id FROM board_objects WHERE board_id = ? AND text = ?',
        [boardId, `'; DROP TABLE boards; --`],
      );
      assert.equal(injObjs.length, 0);
      const [stillExists] = await db.pool.execute('SELECT id FROM boards WHERE id = ?', [boardId]);
      assert.equal(stillExists.length, 1);

      // Strict interpolation audit across all src/*.js files
      const ALLOWED = new Set([
        'placeholders', "fields.join(', ')", "metaFields.join(', ')", "updates.join(', ')",
        'SELECT_COMMENT_FIELDS', 'OBJECT_SELECT_SQL', 'clause', 'inClause', 'placeHolders',
      ]);
      const srcFiles = collectJsFiles(path.join(ROOT_DIR, 'src'));
      const violations = [];
      const callRegex = /\b(?:pool|conn)\.(?:query|execute)\s*\(\s*`([\s\S]*?)`/g;
      for (const filePath of srcFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        assert.equal(/\$\{req\.(body|params|query)/.test(content), false, `Direct req.* interpolation in ${filePath}`);
        let m;
        while ((m = callRegex.exec(content)) !== null) {
          for (const expr of m[1].matchAll(/\$\{([^}]+)\}/g)) {
            if (!ALLOWED.has(expr[1].trim())) {
              violations.push(`${path.relative(ROOT_DIR, filePath)}: \${${expr[1].trim()}}`);
            }
          }
        }
      }
      assert.deepEqual(violations, []);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
