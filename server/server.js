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
const ALLOWED_SHARE_ROLES = new Set(['editor', 'commenter', 'viewer']);
const ROLE_RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };
const USER_COLORS = ['#2563EB', '#059669', '#D97706', '#DC2626', '#7C3AED', '#0891B2'];
const SESSION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds

// MariaDB returns JSON columns as strings; MySQL 8 may return parsed arrays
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

function clampCoord(val, fallback = 80) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100000, Math.max(-100000, Math.round(n)));
}

function formatUntitledBoardName(date = new Date()) {
  const d = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const t = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `Untitled - ${d} ${t}`;
}

function shortSnippet(text, maxLen = 40) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

// Best-effort private user audit logger — never stores passwords or raw tokens
async function logUserAudit(userId, boardId, action, details = '') {
  try {
    await pool.query(
      'INSERT INTO user_audit_logs (id, user_id, board_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [
        makeId('aud'),
        userId || null,
        boardId || null,
        String(action || 'event').slice(0, 64),
        String(details || '').slice(0, 255),
        Date.now(),
      ],
    );
  } catch (err) {
    console.error('User audit log write failed:', err.message);
  }
}

// Best-effort board activity logger — mirrors into the acting user's private audit log
async function logActivity(boardId, userId, action, details = '') {
  try {
    await pool.query(
      'INSERT INTO activity_logs (id, board_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [
        makeId('log'),
        boardId,
        userId || null,
        String(action || 'event').slice(0, 64),
        String(details || '').slice(0, 255),
        Date.now(),
      ],
    );
  } catch (err) {
    console.error('Activity log write failed:', err.message);
  }
  await logUserAudit(userId, boardId, action, details);
}

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

// ==========================================
// CLEAN HTML PAGE ROUTES (no .html in URL)
// ==========================================
app.get('/', (req, res) => res.redirect('/login'));
app.get('/login', (req, res) => res.sendFile(path.join(publicDir, 'login.html')));
app.get('/signup', (req, res) => res.sendFile(path.join(publicDir, 'signup.html')));
app.get('/dashboard', (req, res) => res.sendFile(path.join(publicDir, 'dashboard.html')));
app.get('/board/:boardId', (req, res) => res.sendFile(path.join(publicDir, 'board.html')));
app.get('/share/:token', (req, res) => res.sendFile(path.join(publicDir, 'share.html')));

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    evalHooksEnabled: process.env.ENABLE_EVAL_HOOKS === 'true',
  });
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
    await ensureDefaultWorkspace(userId);
    await logUserAudit(userId, null, 'auth.signup', `Signed up (${email})`);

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
      await logUserAudit(user ? user.id : null, null, 'auth.login_failed', `Failed login attempt (${email})`);
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = makeToken();
    const tokenHash = hashToken(token);
    const expiresAt = Date.now() + SESSION_MS;

    await pool.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [tokenHash, user.id, expiresAt],
    );
    await logUserAudit(user.id, null, 'auth.login', 'Signed in');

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
    await logUserAudit(req.user.id, null, 'auth.logout', 'Signed out');
    res.json({ ok: true });
  }),
);

async function listUserWorkspaces(userId) {
  const [workspaces] = await pool.query(
    `SELECT
       w.id,
       w.name,
       w.owner_id AS ownerId,
       wm.role,
       w.created_at AS createdAt,
       (
         SELECT COUNT(*)
         FROM boards b
         INNER JOIN board_members bm ON bm.board_id = b.id
         WHERE b.workspace_id = w.id AND bm.user_id = ?
       ) AS boardCount
     FROM workspaces w
     INNER JOIN workspace_members wm ON wm.workspace_id = w.id
     WHERE wm.user_id = ?
     ORDER BY w.created_at ASC, w.name ASC`,
    [userId, userId],
  );
  return workspaces;
}

// Ensures every user has at least one workspace and backfills older unassigned boards they own
async function ensureDefaultWorkspace(userId) {
  let workspaces = await listUserWorkspaces(userId);
  if (workspaces.length === 0) {
    const wsId = makeId('ws');
    await pool.query(
      'INSERT INTO workspaces (id, name, owner_id) VALUES (?, ?, ?)',
      [wsId, 'Personal', userId],
    );
    await pool.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')",
      [wsId, userId],
    );
    await pool.query(
      'UPDATE boards SET workspace_id = ? WHERE owner_id = ? AND workspace_id IS NULL',
      [wsId, userId],
    );
    workspaces = await listUserWorkspaces(userId);
  } else {
    await pool.query(
      'UPDATE boards SET workspace_id = ? WHERE owner_id = ? AND workspace_id IS NULL',
      [workspaces[0].id, userId],
    );
  }
  return workspaces;
}

async function listUserBoards(userId) {
  const [boards] = await pool.query(
    `SELECT
       b.id,
       b.name,
       CASE WHEN wm.user_id IS NOT NULL THEN b.workspace_id ELSE NULL END AS workspaceId,
       CASE WHEN wm.user_id IS NOT NULL THEN w.name ELSE NULL END AS workspaceName,
       b.created_at AS createdAt,
       b.updated_at AS updatedAt,
       bm.role,
       owner.name AS ownerName,
       owner.email AS ownerEmail,
       COALESCE(inv.name, owner.name) AS sharedByName,
       COALESCE(inv.email, owner.email) AS sharedByEmail,
       (SELECT COUNT(*) FROM board_objects bo WHERE bo.board_id = b.id) AS objectCount
     FROM boards b
     INNER JOIN board_members bm ON bm.board_id = b.id
     LEFT JOIN workspaces w ON w.id = b.workspace_id
     LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = ?
     LEFT JOIN users owner ON owner.id = b.owner_id
     LEFT JOIN users inv ON inv.id = bm.invited_by
     WHERE bm.user_id = ?
     ORDER BY b.updated_at DESC`,
    [userId, userId],
  );
  return boards;
}

app.get(
  '/api/auth/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const workspaces = await ensureDefaultWorkspace(req.user.id);
    const boards = await listUserBoards(req.user.id);
    res.json({ user: req.user, workspaces, boards });
  }),
);

// ==========================================
// WORKSPACES CRUD (M1 completion)
// ==========================================
app.get(
  '/api/workspaces',
  requireAuth,
  asyncHandler(async (req, res) => {
    const workspaces = await ensureDefaultWorkspace(req.user.id);
    res.json({ workspaces });
  }),
);

app.post(
  '/api/workspaces',
  requireAuth,
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    if (!name) {
      return res.status(400).json({ error: 'Workspace name is required.' });
    }

    const wsId = makeId('ws');
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(
        'INSERT INTO workspaces (id, name, owner_id) VALUES (?, ?, ?)',
        [wsId, name, req.user.id],
      );
      await conn.query(
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')",
        [wsId, req.user.id],
      );
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    await logUserAudit(req.user.id, null, 'workspace.created', `Created workspace "${name}"`);
    res.status(201).json({
      workspace: { id: wsId, name, ownerId: req.user.id, role: 'owner', boardCount: 0 },
    });
  }),
);

app.patch(
  '/api/workspaces/:workspaceId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { workspaceId } = req.params;
    const name = String(req.body?.name || '').trim().slice(0, 120);
    if (!name) {
      return res.status(400).json({ error: 'Workspace name is required.' });
    }

    const [rows] = await pool.query(
      `SELECT w.name, wm.role
       FROM workspaces w
       INNER JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE w.id = ? AND wm.user_id = ?`,
      [workspaceId, req.user.id],
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Workspace not found.' });
    }
    if (rows[0].role !== 'owner') {
      return res.status(403).json({ error: 'Only the workspace owner can rename it.' });
    }

    const oldName = rows[0].name;
    await pool.query('UPDATE workspaces SET name = ? WHERE id = ?', [name, workspaceId]);
    if (oldName !== name) {
      await logUserAudit(
        req.user.id,
        null,
        'workspace.renamed',
        `Renamed workspace from "${oldName}" to "${name}"`,
      );
    }
    res.json({ ok: true, workspace: { id: workspaceId, name } });
  }),
);

app.delete(
  '/api/workspaces/:workspaceId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { workspaceId } = req.params;
    const workspaces = await ensureDefaultWorkspace(req.user.id);
    const target = workspaces.find((w) => w.id === workspaceId);
    if (!target) {
      return res.status(404).json({ error: 'Workspace not found.' });
    }
    if (target.role !== 'owner') {
      return res.status(403).json({ error: 'Only the workspace owner can delete it.' });
    }
    const ownedOthers = workspaces.filter((w) => w.id !== workspaceId && w.role === 'owner');
    if (ownedOthers.length === 0) {
      return res.status(400).json({ error: 'You must keep at least one workspace.' });
    }

    const fallbackWorkspaceId = ownedOthers[0].id;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // Safely move boards into the user's remaining workspace instead of deleting them
      await conn.query(
        'UPDATE boards SET workspace_id = ? WHERE workspace_id = ?',
        [fallbackWorkspaceId, workspaceId],
      );
      await conn.query('DELETE FROM workspace_members WHERE workspace_id = ?', [workspaceId]);
      await conn.query('DELETE FROM workspaces WHERE id = ?', [workspaceId]);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    await logUserAudit(
      req.user.id,
      null,
      'workspace.deleted',
      `Deleted workspace "${target.name}" (boards moved to "${ownedOthers[0].name}")`,
    );
    res.json({ ok: true, fallbackWorkspaceId });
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
    const requestedWsId = req.body?.workspaceId ? String(req.body.workspaceId).trim() : null;

    const userWorkspaces = await ensureDefaultWorkspace(req.user.id);
    let workspaceId = userWorkspaces[0].id;
    let workspaceName = userWorkspaces[0].name;

    if (requestedWsId) {
      const match = userWorkspaces.find((w) => w.id === requestedWsId);
      if (!match) {
        return res.status(403).json({ error: 'You do not have access to that workspace.' });
      }
      workspaceId = match.id;
      workspaceName = match.name;
    }

    let templateObjects = [];
    let defaultName = formatUntitledBoardName();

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
        'INSERT INTO boards (id, name, owner_id, workspace_id) VALUES (?, ?, ?, ?)',
        [boardId, name, req.user.id, workspaceId],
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
            clampCoord(obj.x, 80),
            clampCoord(obj.y, 80),
            Math.min(2000, Math.max(140, Math.round(Number(obj.w) || 220))),
            Math.min(2000, Math.max(110, Math.round(Number(obj.h) || 180))),
            String(obj.text || '').slice(0, 5000),
            String(obj.color || '#FEF08A').slice(0, 32),
          ],
        );
      }

      await conn.commit();
      await logActivity(
        boardId,
        req.user.id,
        'board.created',
        templateId
          ? `Created board "${name}" from template "${defaultName}"`
          : `Created board "${name}"`,
      );
      res.status(201).json({
        board: {
          id: boardId,
          name,
          workspaceId,
          workspaceName,
          role: 'owner',
          objectCount: templateObjects.length,
        },
      });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }),
);

app.patch(
  '/api/boards/:boardId',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(async (req, res) => {
    const { boardId } = req.params;
    const [existing] = await pool.query(
      `SELECT b.name, b.workspace_id AS workspaceId, w.name AS workspaceName
       FROM boards b
       LEFT JOIN workspaces w ON w.id = b.workspace_id
       WHERE b.id = ?`,
      [boardId],
    );
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Board not found.' });
    }
    const oldName = existing[0].name;
    const oldWorkspaceName = existing[0].workspaceName || 'Unassigned';
    let nextName = oldName;
    let nextWorkspaceId = existing[0].workspaceId;
    let nextWorkspaceName = existing[0].workspaceName || null;
    const updates = [];
    const values = [];

    if (req.body?.name !== undefined) {
      const rawName = String(req.body.name ?? '').trim();
      nextName = (rawName || formatUntitledBoardName()).slice(0, 120);
      updates.push('name = ?');
      values.push(nextName);
    }

    if (req.body?.workspaceId !== undefined) {
      const requestedWsId = String(req.body.workspaceId || '').trim();
      const [wsRows] = await pool.query(
        `SELECT wm.workspace_id, w.name
         FROM workspace_members wm
         INNER JOIN workspaces w ON w.id = wm.workspace_id
         WHERE wm.workspace_id = ? AND wm.user_id = ?`,
        [requestedWsId, req.user.id],
      );
      if (wsRows.length === 0) {
        return res.status(403).json({ error: 'You do not have access to that workspace.' });
      }
      nextWorkspaceId = requestedWsId;
      nextWorkspaceName = wsRows[0].name;
      updates.push('workspace_id = ?');
      values.push(nextWorkspaceId);
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update.' });
    }

    values.push(boardId);
    await pool.query(
      `UPDATE boards SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      values,
    );
    if (oldName !== nextName) {
      await logActivity(boardId, req.user.id, 'board.renamed', `Renamed board from "${oldName}" to "${nextName}"`);
    }
    if (existing[0].workspaceId !== nextWorkspaceId) {
      await logActivity(
        boardId,
        req.user.id,
        'board.moved',
        `Moved board "${nextName}" from "${oldWorkspaceName}" to "${nextWorkspaceName}"`,
      );
    }
    res.json({
      ok: true,
      board: { id: boardId, name: nextName, workspaceId: nextWorkspaceId, workspaceName: nextWorkspaceName },
    });
  }),
);

app.delete(
  '/api/boards/:boardId',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(async (req, res) => {
    const { boardId } = req.params;
    const [existing] = await pool.query('SELECT name FROM boards WHERE id = ?', [boardId]);
    const boardName = existing[0]?.name || boardId;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('DELETE FROM board_objects WHERE board_id = ?', [boardId]);
      await conn.query('DELETE FROM share_links WHERE board_id = ?', [boardId]);
      await conn.query('DELETE FROM board_members WHERE board_id = ?', [boardId]);
      await conn.query('DELETE FROM boards WHERE id = ?', [boardId]);
      await conn.commit();
      await logUserAudit(req.user.id, null, 'board.deleted', `Deleted board "${boardName}"`);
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
    const x = clampCoord(req.body?.x, 80);
    const y = clampCoord(req.body?.y, 80);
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

    const snippet = shortSnippet(text);
    const label = type === 'sticky' ? 'sticky note' : type;
    await logActivity(
      boardId,
      req.user.id,
      'object.added',
      snippet ? `Added ${label} "${snippet}"` : `Added ${label}`,
    );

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
      values.push(clampCoord(req.body.x, 0));
    }
    if (req.body?.y !== undefined) {
      fields.push('y = ?');
      values.push(clampCoord(req.body.y, 0));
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

    const changes = [];
    if (req.body?.text !== undefined) {
      const snippet = shortSnippet(req.body.text);
      changes.push(snippet ? `edited text to "${snippet}"` : 'cleared note text');
    }
    if (req.body?.color !== undefined) changes.push('changed color');
    if (req.body?.w !== undefined || req.body?.h !== undefined) changes.push('resized');
    if (req.body?.x !== undefined || req.body?.y !== undefined) changes.push('moved');
    if (req.body?.type !== undefined && ALLOWED_TYPES.has(req.body.type)) {
      changes.push(`changed type to ${req.body.type}`);
    }
    const detail = changes.length > 0
      ? `Updated note: ${changes.join(', ')}`
      : 'Updated board object';
    await logActivity(boardId, req.user.id, 'object.updated', detail);

    res.json({ ok: true });
  }),
);

app.delete(
  '/api/boards/:boardId/objects/:id',
  requireAuth,
  requireBoardRole('editor'),
  asyncHandler(async (req, res) => {
    const { boardId, id } = req.params;
    const [existing] = await pool.query(
      'SELECT type, text FROM board_objects WHERE id = ? AND board_id = ?',
      [id, boardId],
    );
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Object not found.' });
    }

    await pool.query(
      'DELETE FROM board_objects WHERE id = ? AND board_id = ?',
      [id, boardId],
    );
    await pool.query('UPDATE boards SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [boardId]);

    const label = existing[0].type === 'sticky' ? 'sticky note' : existing[0].type;
    const snippet = shortSnippet(existing[0].text);
    await logActivity(
      boardId,
      req.user.id,
      'object.deleted',
      snippet ? `Deleted ${label} "${snippet}"` : `Deleted ${label}`,
    );

    res.json({ ok: true });
  }),
);

// ==========================================
// SHARING, MEMBERS & INVITE LINKS (M1)
// ==========================================
async function listBoardMembers(boardId) {
  const [members] = await pool.query(
    `SELECT u.id AS userId, u.name, u.email, u.color, bm.role
     FROM board_members bm
     INNER JOIN users u ON u.id = bm.user_id
     WHERE bm.board_id = ?
     ORDER BY FIELD(bm.role, 'owner', 'editor', 'commenter', 'viewer'), u.name ASC`,
    [boardId],
  );
  return members;
}

async function listActiveShareLinks(boardId) {
  const [links] = await pool.query(
    `SELECT token, role, expires_at AS expiresAt, created_at AS createdAt
     FROM share_links
     WHERE board_id = ? AND expires_at > ?
     ORDER BY created_at DESC`,
    [boardId, Date.now()],
  );
  return links;
}

app.get(
  '/api/boards/:boardId/access',
  requireAuth,
  requireBoardRole('viewer'),
  asyncHandler(async (req, res) => {
    const { boardId } = req.params;
    const members = await listBoardMembers(boardId);
    const shareLinks = req.boardRole === 'owner' ? await listActiveShareLinks(boardId) : [];
    res.json({ role: req.boardRole, members, shareLinks });
  }),
);

// Owner invites or updates an existing registered user by email
app.post(
  '/api/boards/:boardId/members',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(async (req, res) => {
    const { boardId } = req.params;
    const email = String(req.body?.email || '').trim().toLowerCase();
    const role = String(req.body?.role || 'viewer').trim().toLowerCase();

    if (!email || !ALLOWED_SHARE_ROLES.has(role)) {
      return res.status(400).json({ error: 'Valid email and role (editor, commenter, or viewer) are required.' });
    }

    const [users] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
    if (users.length === 0) {
      return res.status(404).json({ error: 'No registered user found with that email. Ask them to sign up or send a share link.' });
    }
    const targetUserId = users[0].id;

    // Prevent owner from accidentally downgrading their own owner role
    const [existing] = await pool.query(
      'SELECT role FROM board_members WHERE board_id = ? AND user_id = ?',
      [boardId, targetUserId],
    );
    if (existing[0]?.role === 'owner') {
      return res.status(400).json({ error: 'Cannot change the board owner role.' });
    }

    await pool.query(
      `INSERT INTO board_members (board_id, user_id, role, invited_by)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         role = VALUES(role),
         invited_by = COALESCE(invited_by, VALUES(invited_by))`,
      [boardId, targetUserId, role, req.user.id],
    );

    await logActivity(
      boardId,
      req.user.id,
      'member.invited',
      existing[0] ? `Changed ${email} role to ${role}` : `Invited ${email} as ${role}`,
    );

    const members = await listBoardMembers(boardId);
    res.json({ members });
  }),
);

app.delete(
  '/api/boards/:boardId/members/:userId',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(async (req, res) => {
    const { boardId, userId } = req.params;
    const [existing] = await pool.query(
      `SELECT bm.role, u.email
       FROM board_members bm
       LEFT JOIN users u ON u.id = bm.user_id
       WHERE bm.board_id = ? AND bm.user_id = ?`,
      [boardId, userId],
    );
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Member not found on this board.' });
    }
    if (existing[0].role === 'owner') {
      return res.status(400).json({ error: 'Cannot remove the board owner.' });
    }

    await pool.query('DELETE FROM board_members WHERE board_id = ? AND user_id = ?', [boardId, userId]);
    await logActivity(
      boardId,
      req.user.id,
      'member.removed',
      `Removed ${existing[0].email || 'member'} from board`,
    );
    const members = await listBoardMembers(boardId);
    res.json({ members });
  }),
);

app.post(
  '/api/boards/:boardId/share-links',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(async (req, res) => {
    const { boardId } = req.params;
    const role = String(req.body?.role || 'viewer').trim().toLowerCase();
    const rawDays = Number(req.body?.expiresInDays ?? 14);
    const days = Math.min(90, Math.max(1, Math.round(rawDays || 14)));

    if (!ALLOWED_SHARE_ROLES.has(role)) {
      return res.status(400).json({ error: 'Role must be editor, commenter, or viewer.' });
    }

    const token = makeToken();
    const expiresAt = Date.now() + days * 24 * 60 * 60 * 1000;

    await pool.query(
      'INSERT INTO share_links (token, board_id, role, created_by, expires_at) VALUES (?, ?, ?, ?, ?)',
      [token, boardId, role, req.user.id, expiresAt],
    );

    await logActivity(
      boardId,
      req.user.id,
      'share.created',
      `Created ${role} invite link (${days}d)`,
    );

    res.status(201).json({
      shareLink: { token, role, expiresAt },
    });
  }),
);

app.delete(
  '/api/boards/:boardId/share-links/:token',
  requireAuth,
  requireBoardRole('owner'),
  asyncHandler(async (req, res) => {
    const { boardId, token } = req.params;
    const [result] = await pool.query(
      'DELETE FROM share_links WHERE token = ? AND board_id = ?',
      [token, boardId],
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Share link not found.' });
    }
    await logActivity(boardId, req.user.id, 'share.revoked', 'Revoked invite link');
    res.json({ ok: true });
  }),
);

// Preview an invite link before signing in / joining
app.get(
  '/api/share/:token',
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query(
      `SELECT
         sl.board_id AS boardId,
         sl.role,
         sl.expires_at AS expiresAt,
         b.name AS boardName,
         u.name AS sharedByName
       FROM share_links sl
       INNER JOIN boards b ON b.id = sl.board_id
       LEFT JOIN users u ON u.id = sl.created_by
       WHERE sl.token = ?`,
      [req.params.token],
    );
    const link = rows[0];
    if (!link || Number(link.expiresAt) < Date.now()) {
      return res.status(404).json({ error: 'This invite link is invalid or has expired.' });
    }
    res.json({
      boardName: link.boardName,
      role: link.role,
      expiresAt: link.expiresAt,
      sharedByName: link.sharedByName || null,
    });
  }),
);

// Accept an invite link (never downgrades an existing higher role like owner)
app.post(
  '/api/share/:token/join',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [rows] = await pool.query(
      'SELECT board_id AS boardId, role, created_by AS createdBy, expires_at AS expiresAt FROM share_links WHERE token = ?',
      [req.params.token],
    );
    const link = rows[0];
    if (!link || Number(link.expiresAt) < Date.now()) {
      return res.status(404).json({ error: 'This invite link is invalid or has expired.' });
    }

    const [existing] = await pool.query(
      'SELECT role FROM board_members WHERE board_id = ? AND user_id = ?',
      [link.boardId, req.user.id],
    );
    const currentRole = existing[0]?.role;

    let finalRole = link.role;
    if (currentRole && (ROLE_RANK[currentRole] || 0) >= (ROLE_RANK[link.role] || 0)) {
      finalRole = currentRole;
    } else if (currentRole) {
      await pool.query(
        'UPDATE board_members SET role = ?, invited_by = COALESCE(invited_by, ?) WHERE board_id = ? AND user_id = ?',
        [link.role, link.createdBy || null, link.boardId, req.user.id],
      );
      await logActivity(
        link.boardId,
        req.user.id,
        'member.joined',
        `Upgraded role from ${currentRole} to ${link.role} via invite link`,
      );
    } else {
      await pool.query(
        'INSERT INTO board_members (board_id, user_id, role, invited_by) VALUES (?, ?, ?, ?)',
        [link.boardId, req.user.id, link.role, link.createdBy || null],
      );
      await logActivity(
        link.boardId,
        req.user.id,
        'member.joined',
        `Joined board as ${link.role} via invite link`,
      );
    }

    res.json({ boardId: link.boardId, role: finalRole });
  }),
);

// ==========================================
// BOARD ACTIVITY LOGS (M1 — visible to all board members)
// ==========================================
app.get(
  '/api/boards/:boardId/logs',
  requireAuth,
  requireBoardRole('viewer'),
  asyncHandler(async (req, res) => {
    const rawLimit = Number(req.query?.limit ?? 50);
    const limit = Math.min(200, Math.max(1, Math.round(rawLimit || 50)));

    const [logs] = await pool.query(
      `SELECT
         al.id,
         al.action,
         al.details,
         al.created_at AS createdAt,
         u.name AS userName,
         u.email AS userEmail,
         u.color AS userColor
       FROM activity_logs al
       LEFT JOIN users u ON u.id = al.user_id
       WHERE al.board_id = ?
       ORDER BY al.created_at DESC
       LIMIT ?`,
      [req.params.boardId, limit],
    );
    res.json({ logs });
  }),
);

// ==========================================
// USER AUDIT LOGS (M1 — strictly private to the signed-in user)
// ==========================================
app.get(
  '/api/audit-logs',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawLimit = Number(req.query?.limit ?? 50);
    const limit = Math.min(200, Math.max(1, Math.round(rawLimit || 50)));

    const [logs] = await pool.query(
      `SELECT
         ual.id,
         ual.board_id AS boardId,
         b.name AS boardName,
         ual.action,
         ual.details,
         ual.created_at AS createdAt
       FROM user_audit_logs ual
       LEFT JOIN boards b ON b.id = ual.board_id
       WHERE ual.user_id = ?
       ORDER BY ual.created_at DESC
       LIMIT ?`,
      [req.user.id, limit],
    );
    res.json({ logs });
  }),
);

// ==========================================
// EVAL HOOKS (env-flag gated for automated grading)
// ==========================================
app.post(
  '/api/eval/session',
  asyncHandler(async (req, res) => {
    if (process.env.ENABLE_EVAL_HOOKS !== 'true') {
      return res.status(403).json({ error: 'Eval hooks are disabled.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();

      const tag = makeId('eval');
      const roles = ['owner', 'editor', 'commenter', 'viewer'];
      const tokens = {};
      const userIds = {};
      const dummyHash = await hashPassword(makeToken()); // random unusable password
      const expiresAt = Date.now() + SESSION_MS;

      for (let i = 0; i < roles.length; i += 1) {
        const role = roles[i];
        const userId = makeId('u');
        const token = makeToken();
        userIds[role] = userId;
        tokens[role] = token;

        await conn.query(
          'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
          [userId, `Eval ${role}`, `${tag}_${role}@eval.local`, USER_COLORS[i], dummyHash],
        );
        await conn.query(
          'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
          [hashToken(token), userId, expiresAt],
        );
      }

      const boardId = makeId('b');
      await conn.query(
        'INSERT INTO boards (id, name, owner_id) VALUES (?, ?, ?)',
        [boardId, `Eval Board ${tag}`, userIds.owner],
      );

      for (const role of roles) {
        await conn.query(
          'INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)',
          [boardId, userIds[role], role],
        );
      }

      await conn.commit();
      res.status(201).json({
        board_id: boardId,
        owner_token: tokens.owner,
        editor_token: tokens.editor,
        commenter_token: tokens.commenter,
        viewer_token: tokens.viewer,
      });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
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
