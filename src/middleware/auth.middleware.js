/**
 * Authentication and per-board RBAC Express middlewares.
 * Both middlewares use parameterized queries against MySQL to enforce access server-side.
 */
import { pool } from '../database/pool.js';
import { hasBoardRole, hashToken, parseBearer } from '../utils/crypto.js';

/**
 * Verifies the "Authorization: Bearer <token>" header against hashed tokens in sessions.
 * Populates req.user and req.tokenHash on success; responds 401 when missing/expired.
 */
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

/**
 * Enforces a minimum per-board role (viewer < commenter < editor < owner) for the request.
 * Must be mounted after requireAuth so req.user is populated.
 *
 * @param {'viewer'|'commenter'|'editor'|'owner'} minRole - Minimum role allowed.
 * @returns {import('express').RequestHandler}
 */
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

/**
 * Verifies the Bearer session token and minimum per-board role in a single MySQL round trip.
 * Populates req.user, req.tokenHash, and req.boardRole on success; preserves exact 401/403 behavior.
 *
 * @param {'viewer'|'commenter'|'editor'|'owner'} minRole - Minimum role allowed.
 * @returns {import('express').RequestHandler}
 */
export function requireBoardAccess(minRole) {
  return async (req, res, next) => {
    try {
      const token = parseBearer(req.headers.authorization);
      if (!token) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const tokenHash = hashToken(token);
      const boardId = String(req.params.boardId || '');
      const [rows] = await pool.execute(
        `SELECT u.id, u.name, u.email, u.color, s.expires_at, bm.role AS board_role
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         LEFT JOIN board_members bm ON bm.board_id = ? AND bm.user_id = u.id
         WHERE s.token_hash = ?`,
        [boardId, tokenHash],
      );
      const row = rows[0];
      if (!row || Number(row.expires_at) < Date.now()) {
        return res.status(401).json({ error: 'Invalid or expired session' });
      }

      const role = row.board_role;
      if (!role) {
        return res.status(403).json({ error: 'No access to this board' });
      }
      if (!hasBoardRole(role, minRole)) {
        return res.status(403).json({ error: `Requires ${minRole} role (yours is ${role})` });
      }

      req.user = { id: row.id, name: row.name, email: row.email, color: row.color };
      req.tokenHash = tokenHash;
      req.boardRole = role;
      next();
    } catch (err) {
      console.error('Auth/permission check error:', err);
      res.status(500).json({ error: 'Auth check failed' });
    }
  };
}

