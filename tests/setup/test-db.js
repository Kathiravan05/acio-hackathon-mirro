/**
 * Dedicated Real MySQL Test Database Infrastructure (Phase 4).
 *
 * Strictly connects to a real MySQL/MariaDB test database configured via `.env.test`
 * or `TEST_DB_*` environment variables (never falls back to `.env` / `DB_*`).
 *
 * Safety & Integrity Guarantees:
 *   - NEVER mocks or fakes database operations when MySQL is unavailable.
 *   - Returns explicit `{ available: false, reason }` so runners report BLOCKED (never PASS).
 *   - Refuses destructive schema resets unless the DB name includes `test`
 *     (or `ALLOW_NON_TEST_DB=true` is explicitly set).
 *   - Bootstraps schema verbatim from `sql/schema.sql` (never invents schemas).
 *   - Never prints or logs secret credentials.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import mysql from 'mysql2/promise';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..', '..');

let envLoaded = false;

export function loadTestEnv() {
  if (envLoaded) return;
  envLoaded = true;
  const envTestPath = path.join(ROOT_DIR, '.env.test');
  if (fs.existsSync(envTestPath)) {
    dotenv.config({ path: envTestPath, override: false });
  }
}

export function hasExplicitTestDbConfig() {
  loadTestEnv();
  return Boolean(
    fs.existsSync(path.join(ROOT_DIR, '.env.test'))
    || process.env.TEST_DB_HOST
    || process.env.TEST_DB_USER
    || process.env.TEST_DB_NAME,
  );
}

export function getTestDbConfig() {
  loadTestEnv();
  const configured = hasExplicitTestDbConfig();
  const host = process.env.TEST_DB_HOST || '127.0.0.1';
  const port = Number(process.env.TEST_DB_PORT || 3306);
  const user = process.env.TEST_DB_USER || 'root';
  const password = process.env.TEST_DB_PASSWORD ?? '';
  const database = process.env.TEST_DB_NAME || 'mirro_test';
  const allowNonTestDb = process.env.ALLOW_NON_TEST_DB === 'true';

  return { host, port, user, password, database, allowNonTestDb, configured };
}

export function assertSafeTestDatabaseName(dbName, allowNonTestDb = false) {
  const safe = String(dbName || '').trim();
  if (!safe) {
    throw new Error('Test database name is empty. Set TEST_DB_NAME=mirro_test.');
  }
  if (!/^[a-zA-Z0-9_]+$/.test(safe)) {
    throw new Error(`Unsafe test database identifier: "${safe}"`);
  }
  if (!/test/i.test(safe) && !allowNonTestDb) {
    throw new Error(
      `Refusing destructive test operations on database "${safe}" because its name does not contain "test". `
      + 'Set TEST_DB_NAME to a dedicated test database (e.g. mirro_test) or ALLOW_NON_TEST_DB=true.',
    );
  }
  return safe;
}

/**
 * Checks whether a real MySQL server is reachable with current test credentials.
 * Never falls back to mocks. Does not log passwords.
 */
export async function connectTestDatabase({ createIfMissing = false, connectTimeoutMs = 10000 } = {}) {
  const cfg = getTestDbConfig();
  if (!cfg.configured) {
    return {
      available: false,
      reason: 'Missing .env.test (or TEST_DB_* env vars). Copy .env.test.example to .env.test and configure your dedicated test database.',
      database: cfg.database,
      host: cfg.host,
      port: cfg.port,
      pool: null,
    };
  }
  let adminConn = null;
  let pool = null;

  try {
    assertSafeTestDatabaseName(cfg.database, cfg.allowNonTestDb);

    const createPool = () => {
      const p = mysql.createPool({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        database: cfg.database,
        waitForConnections: true,
        connectionLimit: 6,
        queueLimit: 0,
        charset: 'utf8mb4',
        connectTimeout: connectTimeoutMs,
        multipleStatements: false,
      });
      p.on('connection', (conn) => {
        conn.query(
          "SET SESSION sql_mode = IF(FIND_IN_SET('STRICT_TRANS_TABLES', @@SESSION.sql_mode) > 0 OR FIND_IN_SET('STRICT_ALL_TABLES', @@SESSION.sql_mode) > 0, @@SESSION.sql_mode, CONCAT_WS(',', NULLIF(@@SESSION.sql_mode, ''), 'STRICT_TRANS_TABLES'))",
        );
      });
      return p;
    };

    pool = createPool();
    let conn;
    try {
      conn = await pool.getConnection();
    } catch (directErr) {
      if (createIfMissing && directErr?.code === 'ER_BAD_DB_ERROR') {
        await pool.end().catch(() => {});
        pool = null;
        adminConn = await mysql.createConnection({
          host: cfg.host,
          port: cfg.port,
          user: cfg.user,
          password: cfg.password,
          connectTimeout: connectTimeoutMs,
          charset: 'utf8mb4',
        });
        await adminConn.query(
          `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        );
        await adminConn.end();
        adminConn = null;
        pool = createPool();
        conn = await pool.getConnection();
      } else {
        throw directErr;
      }
    }

    try {
      await conn.ping();
    } finally {
      conn.release();
    }

    return {
      available: true,
      reason: null,
      database: cfg.database,
      host: cfg.host,
      port: cfg.port,
      pool,
    };
  } catch (err) {
    if (adminConn) {
      await adminConn.end().catch(() => {});
    }
    if (pool) {
      await pool.end().catch(() => {});
    }
    const code = err?.code || 'DB_UNAVAILABLE';
    const safeMsg = err?.message
      ? String(err.message).replace(cfg.password || '__NO_SECRET__', '***')
      : 'Unable to reach MySQL test database';
    return {
      available: false,
      reason: `Real MySQL test DB unavailable (${code}) at ${cfg.host}:${cfg.port}/${cfg.database}: ${safeMsg}`,
      database: cfg.database,
      host: cfg.host,
      port: cfg.port,
      pool: null,
    };
  }
}

/**
 * Splits `sql/schema.sql` into executable statements, stripping single-line `--` comments.
 * Preserves semicolons inside single-quoted string literals (e.g. template JSON).
 */
export function parseSchemaStatements(schemaSql) {
  const statements = [];
  let buf = '';
  let inSingleQuote = false;
  let escaped = false;

  for (let i = 0; i < schemaSql.length; i += 1) {
    const ch = schemaSql[i];
    const next = schemaSql[i + 1];

    if (!inSingleQuote && ch === '-' && next === '-') {
      while (i < schemaSql.length && schemaSql[i] !== '\n') i += 1;
      buf += '\n';
      continue;
    }

    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\' && inSingleQuote) {
      buf += ch;
      escaped = true;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = !inSingleQuote;
      buf += ch;
      continue;
    }

    if (ch === ';' && !inSingleQuote) {
      const trimmed = buf.trim();
      if (trimmed) statements.push(trimmed);
      buf = '';
      continue;
    }

    buf += ch;
  }

  const tail = buf.trim();
  if (tail) statements.push(tail);
  return statements;
}

/**
 * Applies the real production schema verbatim from `sql/schema.sql` to the test database.
 */
export async function ensureTestSchema(pool) {
  const schemaPath = path.join(ROOT_DIR, 'sql', 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  const statements = parseSchemaStatements(schemaSql);
  const conn = await pool.getConnection();
  try {
    for (const stmt of statements) {
      await conn.query(stmt);
    }
  } finally {
    conn.release();
  }
  return statements.length;
}

export function makeTestRunPrefix(label = 'qa') {
  return `${label}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Cleans up records created by a specific test run email/ID prefix without wiping unrelated rows.
 */
export async function cleanupTestUsersAndBoards(pool, { userIds = [], emailPrefixes = [], boardIds = [], workspaceIds = [] } = {}) {
  const conn = await pool.getConnection();
  try {
    for (const bId of boardIds) {
      await conn.execute('DELETE FROM boards WHERE id = ?', [bId]);
    }
    for (const wsId of workspaceIds) {
      await conn.execute('DELETE FROM workspaces WHERE id = ?', [wsId]);
    }
    for (const uId of userIds) {
      await conn.execute('DELETE FROM users WHERE id = ?', [uId]);
    }
    for (const prefix of emailPrefixes) {
      const [rows] = await conn.execute('SELECT id FROM users WHERE email LIKE ?', [`${prefix}%`]);
      for (const row of rows) {
        await conn.execute('DELETE FROM users WHERE id = ?', [row.id]);
      }
    }
  } finally {
    conn.release();
  }
}

/**
 * Starts an isolated Mirro HTTP + WebSocket server bound to ephemeral port `0`
 * backed by the real test database configured in env vars.
 * Must be called ONLY when real MySQL connectivity is already verified.
 */
export async function startIsolatedMirroServer({ enableEvalHooks = true, closePool = false } = {}) {
  const cfg = getTestDbConfig();
  assertSafeTestDatabaseName(cfg.database, cfg.allowNonTestDb);

  process.env.DB_HOST = cfg.host;
  process.env.DB_PORT = String(cfg.port);
  process.env.DB_USER = cfg.user;
  process.env.DB_PASSWORD = cfg.password;
  process.env.DB_NAME = cfg.database;
  process.env.ENABLE_EVAL_HOOKS = enableEvalHooks ? 'true' : 'false';

  const { default: app } = await import('../../src/app.js');
  const { attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js');
  const { defaultRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js');
  const { pool } = await import('../../src/database/pool.js');

  const server = http.createServer(app);
  const gateway = attachRealtimeGateway(server, { roomManager: defaultRoomManager });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;

  return {
    baseUrl,
    wsBaseUrl,
    pool,
    roomManager: defaultRoomManager,
    gateway,
    async close() {
      await gateway.close().catch(() => {});
      await defaultRoomManager.shutdown().catch(() => {});
      await new Promise((resolve) => server.close(resolve));
      if (closePool) {
        await pool.end().catch(() => {});
      }
    },
  };
}

/**
 * Points `process.env.DB_*` to the verified test database BEFORE importing app modules
 * that bind `src/database/pool.js`. Strictly refuses non-test database names.
 */
export function configureAppPoolForTestDb() {
  const cfg = getTestDbConfig();
  assertSafeTestDatabaseName(cfg.database, cfg.allowNonTestDb);
  process.env.DB_HOST = cfg.host;
  process.env.DB_PORT = String(cfg.port);
  process.env.DB_USER = cfg.user;
  process.env.DB_PASSWORD = cfg.password;
  process.env.DB_NAME = cfg.database;
  return cfg;
}

/**
 * Test guard: skips with explicit `BLOCKED:` reason when real MySQL is unreachable.
 * Never returns true without a live verified connection.
 */
export function requireLiveDb(t, db) {
  if (!db?.available || !db?.pool) {
    const reason = db?.reason || 'Real MySQL test database is not connected';
    t.skip(`BLOCKED: ${reason}`);
    return false;
  }
  return true;
}

function makeShortId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function sha256Hex(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

async function hashScryptPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, key) => {
      if (err) return reject(err);
      resolve(`${salt}:${key.toString('hex')}`);
    });
  });
}

/**
 * Inserts a real user row (salted scrypt password) and a real session row (SHA-256 token hash).
 */
export async function seedUserWithSession(
  pool,
  {
    prefix = 'qa',
    name = 'QA User',
    email = null,
    password = 'TestPassword!123',
    color = '#2563EB',
    expiresOffsetMs = 60 * 60 * 1000,
  } = {},
) {
  const id = makeShortId('u');
  const safeEmail = email || `${prefix}_${id}@example.test`;
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(token);
  const passwordHash = await hashScryptPassword(password);
  const expiresAt = Date.now() + expiresOffsetMs;

  await pool.execute(
    'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
    [id, name, safeEmail, color, passwordHash],
  );
  await pool.execute(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    [tokenHash, id, expiresAt],
  );

  return { id, name, email: safeEmail, color, password, passwordHash, token, tokenHash, expiresAt };
}

/**
 * Inserts a real workspace, workspace_members ('owner'), board, and board_members ('owner').
 */
export async function seedWorkspaceAndBoard(
  pool,
  {
    userId,
    wsName = 'QA Workspace',
    boardName = 'QA Board',
    bgColor = '#F8FAFC',
  } = {},
) {
  const wsId = makeShortId('ws');
  const boardId = makeShortId('brd');

  await pool.execute(
    'INSERT INTO workspaces (id, name, owner_id) VALUES (?, ?, ?)',
    [wsId, wsName, userId],
  );
  await pool.execute(
    'INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)',
    [wsId, userId, 'owner'],
  );
  await pool.execute(
    'INSERT INTO boards (id, workspace_id, name, owner_id, bg_color) VALUES (?, ?, ?, ?, ?)',
    [boardId, wsId, boardName, userId, bgColor],
  );
  await pool.execute(
    'INSERT INTO board_members (board_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)',
    [boardId, userId, 'owner', userId],
  );

  return { wsId, boardId, wsName, boardName, bgColor };
}

/**
 * Adds or updates a real board_members row.
 */
export async function seedBoardMember(pool, { boardId, userId, role = 'viewer', invitedBy = null }) {
  await pool.execute(
    `INSERT INTO board_members (board_id, user_id, role, invited_by)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE role = VALUES(role), invited_by = VALUES(invited_by)`,
    [boardId, userId, role, invitedBy],
  );
}

/**
 * Inserts a real board_objects row using the exact 21-column schema.
 */
export async function seedBoardObject(pool, boardId, obj = {}) {
  const id = obj.id || makeShortId('obj');
  const row = {
    id,
    boardId,
    type: obj.type || 'sticky',
    x: obj.x ?? 40,
    y: obj.y ?? 40,
    w: obj.w ?? 200,
    h: obj.h ?? 150,
    text: obj.text ?? '',
    color: obj.color || '#FEF08A',
    rotation: obj.rotation ?? 0,
    textColor: obj.textColor || '#0F172A',
    fontFamily: obj.fontFamily || 'sans',
    fontSize: obj.fontSize ?? 0,
    isBold: obj.isBold ? 1 : 0,
    isItalic: obj.isItalic ? 1 : 0,
    bgColor: obj.bgColor ?? '',
    flipX: obj.flipX ? 1 : 0,
    flipY: obj.flipY ? 1 : 0,
    textAlign: obj.textAlign || '',
    textVAlign: obj.textVAlign || '',
    zIndex: obj.zIndex ?? 0,
  };
  await pool.execute(
    `INSERT INTO board_objects (
       id, board_id, type, x, y, w, h, text, color, rotation,
       text_color, font_family, font_size, is_bold, is_italic, bg_color,
       flip_x, flip_y, text_align, text_valign, z_index
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id, row.boardId, row.type, row.x, row.y, row.w, row.h, row.text, row.color, row.rotation,
      row.textColor, row.fontFamily, row.fontSize, row.isBold, row.isItalic, row.bgColor,
      row.flipX, row.flipY, row.textAlign, row.textVAlign, row.zIndex,
    ],
  );
  return row;
}

