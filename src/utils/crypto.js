/**
 * Cryptographic and authentication helper utilities (Node built-in crypto only).
 * Used by auth middleware, auth services, share-link generation, and unit tests.
 */
import crypto from 'crypto';
import { ROLE_RANK } from '../constants/board.constants.js';

/**
 * Checks whether a user's board role meets or exceeds the minimum required role.
 *
 * @param {string} role - User's assigned board role (viewer/commenter/editor/owner).
 * @param {string} minRole - Minimum role required for the requested operation.
 * @returns {boolean} True when authorized, false for unknown or insufficient roles.
 */
export function hasBoardRole(role, minRole) {
  return (ROLE_RANK[role] || 0) >= (ROLE_RANK[minRole] || 99);
}

/**
 * Generates a readable, collision-resistant identifier with a semantic prefix.
 *
 * @param {string} prefix - Short entity prefix (e.g., "u", "b", "ws", "obj", "log").
 * @returns {string} Prefixed 12-hex-character ID (e.g., "b_a1b2c3d4e5f6").
 */
export function makeId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Generates a cryptographically strong 256-bit random token safe for URLs and Bearer headers.
 *
 * @returns {string} Base64url-encoded session or invite token.
 */
export function makeToken() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Computes a deterministic SHA-256 hex digest so raw session tokens are never stored in MySQL.
 *
 * @param {string} token - Raw Bearer token supplied by the client.
 * @returns {string} 64-character lowercase hexadecimal digest.
 */
export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Hashes a plaintext password using salted scrypt ("salt:derivedKey", 161 chars).
 *
 * @param {string} password - User-supplied plaintext password.
 * @returns {Promise<string>} Salted hash suitable for storage in users.password_hash.
 */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (err, key) => {
      if (err) return reject(err);
      resolve(`${salt}:${key.toString('hex')}`);
    });
  });
}

/**
 * Verifies a plaintext password against a stored salted scrypt hash using constant-time comparison.
 *
 * @param {string} password - Candidate plaintext password.
 * @param {string} storedHash - Stored hash formatted as "<salt>:<hexKey>".
 * @returns {Promise<boolean>} True only when the derived key matches exactly.
 */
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

/**
 * Extracts the raw token from an HTTP "Authorization: Bearer <token>" header.
 *
 * @param {string|undefined} header - Raw Authorization header value.
 * @returns {string|null} Trimmed token string, or null when missing or non-Bearer.
 */
export function parseBearer(header) {
  const match = String(header || '').match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
