// Server-only authentication and role-based access helpers (zero extra npm packages).
// Browser helpers live in public/js/api.js so server and client concerns stay cleanly separated.
import { pool } from './db.js';
import {
  ROLE_RANK,
  hasBoardRole,
  makeId,
  makeToken,
  hashToken,
  hashPassword,
  verifyPassword,
  parseBearer,
} from './helpers.js';

export {
  ROLE_RANK,
  hasBoardRole,
  makeId,
  makeToken,
  hashToken,
  hashPassword,
  verifyPassword,
  parseBearer,
};

// Middleware 1: verifies Bearer token against sessions table (expires_at stored in ms)
export async function requireAuth(req, res, next) {
  try {
    const token = parseBearer(req.headers.authorization);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const tokenHash = hashToken(token);
    const [rows] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.color, s.expires_at
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
      [tokenHash],
    );
    const row = rows[0];
    if (!row || Number(row.expires_at) < Date.now()) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    req.user = { id: row.id, name: row.name, email: row.email, color: row.color };
    req.tokenHash = tokenHash;
    next();
  } catch (err) {
    console.error('Auth error:', err);
    res.status(500).json({ error: 'Auth check failed' });
  }
}

// Middleware 2: enforces per-board role server-side for every request
export function requireBoardRole(minRole) {
  return async (req, res, next) => {
    try {
      const boardId = String(req.params.boardId || '');
      const [rows] = await pool.execute(
        'SELECT role FROM board_members WHERE board_id = ? AND user_id = ?',
        [boardId, req.user.id],
      );
      const role = rows[0]?.role;
      if (!role) {
        return res.status(403).json({ error: 'No access to this board' });
      }
      if (!hasBoardRole(role, minRole)) {
        return res.status(403).json({ error: `Requires ${minRole} role (yours is ${role})` });
      }
      req.boardRole = role;
      next();
    } catch (err) {
      console.error('Permission check error:', err);
      res.status(500).json({ error: 'Permission check failed' });
    }
  };
}
