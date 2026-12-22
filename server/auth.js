// Server-only authentication and role-based access helpers (zero extra npm packages).
// Browser helpers live in public/js/api.js so server and client concerns stay cleanly separated.
import crypto from 'crypto';
import { pool } from './db.js';

// Numeric ranks make role checks simple:
// owner (4) automatically passes editor (3), commenter (2), and viewer (1) checks.
const ROLE_RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

// Creates readable unique IDs like "u_a1b2c3d4e5f6" or "b_9f8e7d6c5b4a"
export function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

// Creates a random 256-bit login session token returned to the browser
export function makeToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// Store only SHA-256 hashes of session tokens in MySQL
export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Salted scrypt password hash -> "salt:hash" (161 chars, fits easily in VARCHAR(255))
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, key) => {
      if (err) return reject(err);
      resolve(`${salt}:${key.toString('hex')}`);
    });
  });
}

// Constant-time password comparison against stored "salt:hash"
export function verifyPassword(password, storedHash) {
  const [salt, keyHex] = String(storedHash || '').split(':');
  if (!salt || !keyHex) return Promise.resolve(false);
  const expected = Buffer.from(keyHex, 'hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, key) => {
      if (err) return reject(err);
      if (key.length !== expected.length) return resolve(false);
      resolve(crypto.timingSafeEqual(key, expected));
    });
  });
}

// Extracts "<token>" from "Authorization: Bearer <token>"
export function parseBearer(header) {
  const match = String(header || '').match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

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
      if ((ROLE_RANK[role] || 0) < (ROLE_RANK[minRole] || 99)) {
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
