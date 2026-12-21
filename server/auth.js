// Built-in Node.js cryptography module (zero extra npm packages, low RAM)
import crypto from 'crypto';
import { pool } from './db.js';

// WHY numeric ranks? Makes role checks simple:
// an "owner" (4) automatically passes checks that require "editor" (3) or "viewer" (1).
const ROLE_RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

// Creates readable unique IDs like "u_a1b2c3d4e5f6" or "st_9f8e7d6c5b4a"
export function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

// Creates a random 256-bit login session token returned to the browser
export function makeToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// WHY hash session tokens?
// If someone ever leaked the sessions table, they still couldn't impersonate logged-in users.
export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// WHY scrypt + random salt?
// Never store plain passwords in MySQL. A random salt guarantees two users with
// the same password get completely different stored hashes.
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) return reject(err);
      resolve(`${salt}:${key.toString('hex')}`); // saved as "salt:hash"
    });
  });
}

// Checks a login password against the stored "salt:hash" string.
// timingSafeEqual compares in constant time so attackers can't guess bytes via timing.
export function verifyPassword(password, storedHash) {
  const [salt, keyHex] = String(storedHash).split(':');
  if (!salt || !keyHex) return Promise.resolve(false);
  const expected = Buffer.from(keyHex, 'hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) return reject(err);
      if (key.length !== expected.length) return resolve(false);
      resolve(crypto.timingSafeEqual(key, expected));
    });
  });
}

// Extracts "<token>" from the HTTP header: "Authorization: Bearer <token>"
export function parseBearer(header) {
  const match = String(header || '').match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

// MIDDLEWARE 1: Who is calling this API?
// Blocks unauthenticated requests with 401 before the route code even runs.
export async function requireAuth(req, res, next) {
  try {
    const token = parseBearer(req.headers.authorization);
    if (!token) return res.status(401).json({ error: 'Authentication required' });

    // ? placeholder prevents SQL injection (MySQL treats tokenHash strictly as data)
    const [rows] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.color, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
      [hashToken(token)]
    );
    const row = rows[0];
    if (!row || Number(row.expires_at) < Date.now()) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    // Attach logged-in user so downstream routes can read req.user
    req.user = { id: row.id, name: row.name, email: row.email, color: row.color };
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Auth check failed' });
  }
}

// MIDDLEWARE 2: What is this user allowed to do on THIS specific board?
// WHY checked on the server? Anyone can edit browser JS, so hiding buttons isn't security.
export function requireBoardRole(minRole) {
  return async (req, res, next) => {
    try {
      const boardId = String(req.params.boardId || '');
      const [rows] = await pool.execute(
        'SELECT role FROM board_members WHERE board_id = ? AND user_id = ?',
        [boardId, req.user.id]
      );
      const role = rows[0]?.role;
      if (!role) return res.status(403).json({ error: 'No access to this board' });
      if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
        return res.status(403).json({ error: `Requires ${minRole} role (yours is ${role})` });
      }
      req.boardRole = role;
      next();
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Permission check failed' });
    }
  };
}
