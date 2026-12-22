import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool, verifyDatabaseConnection } from './db.js';
import {
  makeId,
  makeToken,
  hashToken,
  hashPassword,
  verifyPassword,
  parseBearer,
  requireAuth,
  requireBoardRole,
} from './auth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, '..', 'public');

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(publicDir));

const ALLOWED_TYPES = new Set(['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']);
const USER_COLORS = ['#2563EB', '#059669', '#D97706', '#DC2626', '#7C3AED', '#0891B2'];
const SESSION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds

// MariaDB on alwaysdata returns JSON columns as strings; MySQL 8 may return parsed arrays
function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// ==========================================
// CLEAN HTML PAGE ROUTES (no .html in URL)
// ==========================================
app.get('/', (req, res) => res.redirect('/dashboard'));
app.get('/login', (req, res) => res.sendFile(path.join(publicDir, 'login.html')));
app.get('/signup', (req, res) => res.sendFile(path.join(publicDir, 'signup.html')));
app.get('/dashboard', (req, res) => res.sendFile(path.join(publicDir, 'dashboard.html')));
app.get('/board/:boardId', (req, res) => res.sendFile(path.join(publicDir, 'board.html')));

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

// ==========================================
// AUTH ROUTES
// ==========================================
app.post(
  ['/api/auth/register', '/api/auth/signup'],
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!name || !email || !email.includes('@') || password.length < 6) {
      return res.status(400).json({
        error: 'Name, valid email, and password (min 6 characters) are required.',
      });
    }

    const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const userId = makeId('u');
    const color = USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
    const passwordHash = await hashPassword(password);

    await pool.query(
      'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
      [userId, name, email, color, passwordHash],
    );

    const token = makeToken();
    const tokenHash = hashToken(token);
    const expiresAt = Date.now() + SESSION_MS;

    await pool.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [tokenHash, userId, expiresAt],
    );

    res.status(201).json({
      token,
      user: { id: userId, name, email, color },
    });
  }),
);

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const [rows] = await pool.query(
      'SELECT id, name, email, color, password_hash FROM users WHERE email = ?',
      [email],
    );
    const user = rows[0];
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = makeToken();
    const tokenHash = hashToken(token);
    const expiresAt = Date.now() + SESSION_MS;

    await pool.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [tokenHash, user.id, expiresAt],
    );

    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, color: user.color },
    });
  }),
);

app.post(
  '/api/auth/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    const tokenHash = req.tokenHash || (() => {
      const token = parseBearer(req.headers.authorization);
      return token ? hashToken(token) : null;
    })();
    if (tokenHash) {
      await pool.query('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    }
    res.json({ ok: true });
  }),
);

async function listUserBoards(userId) {
  const [boards] = await pool.query(
    `SELECT
       b.id,
       b.name,
       b.created_at AS createdAt,
       b.updated_at AS updatedAt,
       bm.role,
       (SELECT COUNT(*) FROM board_objects bo WHERE bo.board_id = b.id) AS objectCount
     FROM boards b
     INNER JOIN board_members bm ON bm.board_id = b.id
     WHERE bm.user_id = ?
     ORDER BY b.updated_at DESC`,
    [userId],
  );
  return boards;
}

app.get(
  '/api/auth/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const boards = await listUserBoards(req.user.id);
    res.json({ user: req.user, boards });
  }),
);

// ==========================================
// DYNAMIC TEMPLATES (stored in MySQL)
// ==========================================
app.get(
  '/api/templates',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [templates] = await pool.query(
      `SELECT id, name, description, category
       FROM templates
       WHERE is_active = 1
       ORDER BY sort_order ASC, name ASC`,
    );
    res.json({ templates });
  }),
);

// ==========================================
// BOARDS CRUD
// ==========================================
app.get(
  '/api/boards',
  requireAuth,
  asyncHandler(async (req, res) => {
    const boards = await listUserBoards(req.user.id);
    res.json({ boards });
  }),
);

app.post(
  '/api/boards',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawName = String(req.body?.name || '').trim();
    const templateId = req.body?.templateId ? String(req.body.templateId).trim() : null;

    let templateObjects = [];
    let defaultName = 'Untitled Board';

    if (templateId) {
      const [tplRows] = await pool.query(
        'SELECT name, objects_json FROM templates WHERE id = ? AND is_active = 1',
        [templateId],
      );
      if (tplRows.length === 0) {
        return res.status(404).json({ error: 'Template not found or inactive.' });
      }
      defaultName = tplRows[0].name;
      templateObjects = parseJsonArray(tplRows[0].objects_json);
    }

    const name = (rawName || defaultName).slice(0, 120);

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const boardId = makeId('b');
      await conn.query(
        'INSERT INTO boards (id, name, owner_id) VALUES (?, ?, ?)',
        [boardId, name, req.user.id],
      );
      await conn.query(
        "INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, 'owner')",
        [boardId, req.user.id],
      );

      for (const obj of templateObjects) {
        const type = ALLOWED_TYPES.has(obj.type) ? obj.type : 'sticky';
        const objId = makeId('obj');
        await conn.query(
          `INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            objId,
            boardId,
            type,
            Math.max(0, Math.round(Number(obj.x) || 80)),
            Math.max(0, Math.round(Number(obj.y) || 80)),
            Math.min(2000, Math.max(140, Math.round(Number(obj.w) || 220))),
            Math.min(2000, Math.max(110, Math.round(Number(obj.h) || 180))),
            String(obj.text || '').slice(0, 5000),
            String(obj.color || '#FEF08A').slice(0, 32),
          ],
        );
      }

      await conn.commit();
      res.status(201).json({
        board: { id: boardId, name, role: 'owner', objectCount: templateObjects.length },
      });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }),
);

app.delete(
  '/api/boards/:boardId',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(async (req, res) => {
    const { boardId } = req.params;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('DELETE FROM board_objects WHERE board_id = ?', [boardId]);
      await conn.query('DELETE FROM board_members WHERE board_id = ?', [boardId]);
      await conn.query('DELETE FROM boards WHERE id = ?', [boardId]);
      await conn.commit();
      res.json({ ok: true });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }),
);

// ==========================================
// BOARD OBJECTS CRUD (role enforced!)
// ==========================================
app.get(
  '/api/boards/:boardId/objects',
  requireAuth,
  requireBoardRole('viewer'),
  asyncHandler(async (req, res) => {
    const [objects] = await pool.query(
      `SELECT id, board_id AS boardId, type, x, y, w, h, text, color
       FROM board_objects
       WHERE board_id = ?
       ORDER BY created_at ASC`,
      [req.params.boardId],
    );
    res.json({ objects });
  }),
);

app.post(
  '/api/boards/:boardId/objects',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(async (req, res) => {
    const { boardId } = req.params;
    const type = ALLOWED_TYPES.has(req.body?.type) ? req.body.type : 'sticky';
    const x = Math.max(0, Math.round(Number(req.body?.x) || 80));
    const y = Math.max(0, Math.round(Number(req.body?.y) || 80));
    const w = Math.min(2000, Math.max(140, Math.round(Number(req.body?.w) || 220)));
    const h = Math.min(2000, Math.max(110, Math.round(Number(req.body?.h) || 180)));
    const text = String(req.body?.text || '').slice(0, 5000);
    const color = String(req.body?.color || '#FEF08A').slice(0, 32);

    const id = makeId('obj');
    await pool.query(
      `INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, boardId, type, x, y, w, h, text, color],
    );
    await pool.query('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [boardId]);

    res.status(201).json({
      id,
      object: { id, boardId, type, x, y, w, h, text, color },
    });
  }),
);

app.patch(
  '/api/boards/:boardId/objects/:id',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(async (req, res) => {
    const { boardId, id } = req.params;
    const fields = [];
    const values = [];

    if (req.body?.x !== undefined) {
      fields.push('x = ?');
      values.push(Math.max(0, Math.round(Number(req.body.x) || 0)));
    }
    if (req.body?.y !== undefined) {
      fields.push('y = ?');
      values.push(Math.max(0, Math.round(Number(req.body.y) || 0)));
    }
    if (req.body?.w !== undefined) {
      fields.push('w = ?');
      values.push(Math.min(2000, Math.max(140, Math.round(Number(req.body.w) || 220))));
    }
    if (req.body?.h !== undefined) {
      fields.push('h = ?');
      values.push(Math.min(2000, Math.max(110, Math.round(Number(req.body.h) || 180))));
    }
    if (req.body?.text !== undefined) {
      fields.push('text = ?');
      values.push(String(req.body.text).slice(0, 5000));
    }
    if (req.body?.color !== undefined) {
      fields.push('color = ?');
      values.push(String(req.body.color).slice(0, 32));
    }
    if (req.body?.type !== undefined && ALLOWED_TYPES.has(req.body.type)) {
      fields.push('type = ?');
      values.push(req.body.type);
    }

    if (fields.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update.' });
    }

    values.push(id, boardId);
    const [result] = await pool.query(
      `UPDATE board_objects SET ${fields.join(', ')} WHERE id = ? AND board_id = ?`,
      values,
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Object not found.' });
    }

    await pool.query('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [boardId]);
    res.json({ ok: true });
  }),
);

app.delete(
  '/api/boards/:boardId/objects/:id',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(async (req, res) => {
    const { boardId, id } = req.params;
    const [result] = await pool.query(
      'DELETE FROM board_objects WHERE id = ? AND board_id = ?',
      [id, boardId],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Object not found.' });
    }

    await pool.query('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [boardId]);
    res.json({ ok: true });
  }),
);

// ==========================================
// ERROR HANDLER
// ==========================================
app.use((err, req, res, _next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

const HOST = process.env.IP || '::';
const PORT = Number(process.env.PORT || 3000);

app.listen(PORT, HOST, async () => {
  console.log(`Mirro running on http://localhost:${PORT} (bound to ${HOST})`);
  try {
    await verifyDatabaseConnection();
    console.log(`MySQL connected -> db="${process.env.DB_NAME || 'mirro'}" host="${process.env.DB_HOST || 'localhost'}"`);
  } catch (err) {
    console.error('MySQL connection check failed:', err.message);
  }
});
