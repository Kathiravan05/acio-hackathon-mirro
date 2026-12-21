import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from './db.js';
import {
  hashPassword,
  hashToken,
  makeId,
  makeToken,
  parseBearer,
  requireAuth,
  requireBoardRole,
  verifyPassword,
} from './auth.js';

// In ES modules ("type": "module"), these two lines compute the current folder path
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, '..', 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.IP || '::';

// Strict allowlist of object types allowed on the whiteboard
const ALLOWED_TYPES = new Set(['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']);

const app = express();
// Parses incoming JSON request bodies (capped at 1 MB to protect RAM)
app.use(express.json({ limit: '1mb' }));
// Serves CSS and JS files so pages can load /css/style.css and /js/api.js
app.use('/css', express.static(path.join(publicDir, 'css')));
app.use('/js', express.static(path.join(publicDir, 'js')));

// --- CLEAN PAGE ROUTES ---
// WHY? This replaces PHP — users see /login, /signup, /dashboard with NO .html extension.
app.get('/', (_req, res) => res.redirect('/login'));
app.get('/login', (_req, res) => res.sendFile(path.join(publicDir, 'login.html')));
app.get('/signup', (_req, res) => res.sendFile(path.join(publicDir, 'signup.html')));
app.get('/dashboard', (_req, res) => res.sendFile(path.join(publicDir, 'dashboard.html')));

// Simple endpoint to check the server and MySQL are both alive
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, db: 'connected' });
  } catch {
    res.status(500).json({ ok: false, error: 'Database connection failed' });
  }
});

// ==================== AUTH ROUTES ====================
app.post('/api/auth/register', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!name || !email.includes('@') || password.length < 6) {
      return res.status(400).json({ error: 'Name, valid email, and 6+ char password required' });
    }

    // Prevent duplicate accounts using the same email
    const [existing] = await pool.execute('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const now = Date.now();
    const userId = makeId('u');
    const boardId = makeId('brd');
    const passwordHash = await hashPassword(password);
    const token = makeToken();

    // 1. Save the new user
    await pool.execute(
      'INSERT INTO users (id, name, email, password_hash, color, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, name, email, passwordHash, '#2563EB', now]
    );
    // 2. Create one empty starter board so the dashboard works immediately
    await pool.execute(
      'INSERT INTO boards (id, name, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [boardId, 'My First Board', userId, now, now]
    );
    // 3. Assign role = 'owner' for THIS board inside board_members
    await pool.execute(
      'INSERT INTO board_members (board_id, user_id, role, added_at) VALUES (?, ?, ?, ?)',
      [boardId, userId, 'owner', now]
    );
    // 4. Create a 14-day login session (store only the SHA-256 hash)
    await pool.execute(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      [hashToken(token), userId, now, now + 14 * 86_400_000]
    );

    res.status(201).json({
      token,
      user: { id: userId, name, email, color: '#2563EB' },
      defaultBoardId: boardId,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    const [rows] = await pool.execute(
      'SELECT id, name, email, color, password_hash FROM users WHERE email = ?',
      [email]
    );
    const user = rows[0];
    // Return the same message whether email or password was wrong (prevents account guessing)
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const now = Date.now();
    const token = makeToken();
    await pool.execute(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      [hashToken(token), user.id, now, now + 14 * 86_400_000]
    );

    // Fetch user's most recently updated board so /dashboard opens it automatically
    const [boards] = await pool.execute(
      `SELECT b.id FROM boards b
       JOIN board_members bm ON bm.board_id = b.id
       WHERE bm.user_id = ?
       ORDER BY b.updated_at DESC LIMIT 1`,
      [user.id]
    );

    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, color: user.color },
      defaultBoardId: boards[0]?.id || null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// Deletes the session row so the old token stops working immediately
app.post('/api/auth/logout', async (req, res) => {
  const token = parseBearer(req.headers.authorization);
  if (token) {
    await pool.execute('DELETE FROM sessions WHERE token_hash = ?', [hashToken(token)]);
  }
  res.json({ ok: true });
});

// Used by dashboard.html on load to verify the user is logged in and fetch their boards + roles
app.get('/api/auth/me', requireAuth, async (req, res) => {
  const [boards] = await pool.execute(
    `SELECT b.id, b.name, bm.role, b.updated_at
     FROM boards b
     JOIN board_members bm ON bm.board_id = b.id
     WHERE bm.user_id = ?
     ORDER BY b.updated_at DESC`,
    [req.user.id]
  );
  res.json({ user: req.user, boards });
});

// ==================== BOARD OBJECTS API ====================
// Minimum role: viewer (anyone on the board can read objects)
app.get('/api/boards/:boardId/objects', requireAuth, requireBoardRole('viewer'), async (req, res) => {
  const [rows] = await pool.execute(
    'SELECT id, type, x, y, w, h, text, color, z_index AS zIndex FROM board_objects WHERE board_id = ? ORDER BY z_index ASC',
    [req.params.boardId]
  );
  res.json({ objects: rows });
});

// Minimum role: editor (viewer and commenter get 403 Forbidden automatically)
app.post('/api/boards/:boardId/objects', requireAuth, requireBoardRole('editor'), async (req, res) => {
  const type = String(req.body?.type || 'sticky');
  if (!ALLOWED_TYPES.has(type)) {
    return res.status(400).json({ error: 'Invalid object type' });
  }

  // Generate ID and safely validate position (x, y), size (w, h), text, and color
  const id = makeId(type.slice(0, 2));
  const x = Number.isFinite(Number(req.body?.x)) ? Number(req.body.x) : 120;
  const y = Number.isFinite(Number(req.body?.y)) ? Number(req.body.y) : 120;
  const w = Number.isFinite(Number(req.body?.w)) ? Number(req.body.w) : 180;
  const h = Number.isFinite(Number(req.body?.h)) ? Number(req.body.h) : 140;
  const text = String(req.body?.text ?? '').slice(0, 4000);
  const color = String(req.body?.color || '#FEF08A').slice(0, 20);
  const now = Date.now();

  await pool.execute(
    `INSERT INTO board_objects (id, board_id, type, x, y, w, h, text, color, z_index, author_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 10, ?, ?)`,
    [id, req.params.boardId, type, x, y, w, h, text, color, req.user.id, now]
  );
  await pool.execute('UPDATE boards SET updated_at = ? WHERE id = ?', [now, req.params.boardId]);

  res.status(201).json({ id });
});

// Updates ONLY the fields sent by the client (e.g. just x/y when dragged, or just text when edited)
app.patch('/api/boards/:boardId/objects/:id', requireAuth, requireBoardRole('editor'), async (req, res) => {
  // Allowlist prevents clients from overwriting protected columns like board_id or author_id
  const allowed = { x: 'x', y: 'y', w: 'w', h: 'h', text: 'text', color: 'color', zIndex: 'z_index' };
  const sets = [];
  const params = [];

  for (const [key, col] of Object.entries(allowed)) {
    if (req.body?.[key] !== undefined) {
      sets.push(`${col} = ?`);
      params.push(key === 'text' || key === 'color' ? String(req.body[key]) : Number(req.body[key]));
    }
  }
  if (sets.length === 0) return res.status(400).json({ error: 'No valid fields to update' });

  sets.push('updated_at = ?');
  params.push(Date.now(), req.params.id, req.params.boardId);

  // AND board_id = ? ensures an editor on Board A can't edit an object on Board B
  const [result] = await pool.execute(
    `UPDATE board_objects SET ${sets.join(', ')} WHERE id = ? AND board_id = ?`,
    params
  );
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Object not found' });

  res.json({ ok: true, id: req.params.id });
});

app.delete('/api/boards/:boardId/objects/:id', requireAuth, requireBoardRole('editor'), async (req, res) => {
  const [result] = await pool.execute(
    'DELETE FROM board_objects WHERE id = ? AND board_id = ?',
    [req.params.id, req.params.boardId]
  );
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Object not found' });
  res.json({ ok: true, id: req.params.id });
});

// Start listening on port 3000 (serves pages + REST API on one single port)

app.listen(PORT, HOST, () => {
  console.log(`Mirro running on http://[${HOST}]:${PORT}`);
});