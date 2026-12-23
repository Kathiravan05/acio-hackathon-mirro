// Pure, zero-dependency server helpers (no database or Express imports).
// Reused by server/auth.js, server/server.js, and unit tests.
import crypto from 'crypto';

export const ALLOWED_TYPES = new Set(['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']);
export const ALLOWED_SHARE_ROLES = new Set(['editor', 'commenter', 'viewer']);

// Numeric ranks make role checks simple:
// owner (4) automatically passes editor (3), commenter (2), and viewer (1) checks.
export const ROLE_RANK = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

export function hasBoardRole(role, minRole) {
  return (ROLE_RANK[role] || 0) >= (ROLE_RANK[minRole] || 99);
}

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

// MariaDB returns JSON columns as strings; MySQL 8 may return parsed arrays
export function parseJsonArray(val) {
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

export function clampCoord(val, fallback = 80) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100000, Math.max(-100000, Math.round(n)));
}

export function formatUntitledBoardName(date = new Date()) {
  const d = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const t = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return `Untitled - ${d} ${t}`;
}

export function shortSnippet(text, maxLen = 40) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}
