/**
 * Authentication and session SQL data-access queries.
 * @module modules/authentication/auth.model
 */
import { pool } from '../../database/pool.js';

/**
 * Checks whether an account already exists with the given email.
 * @param {string} email
 * @returns {Promise<boolean>}
 */
export async function userEmailExists(email) {
  const [rows] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  return rows.length > 0;
}

/**
 * Finds a user record by email including password hash for credential verification.
 * @param {string} email
 * @returns {Promise<object|null>}
 */
export async function findUserByEmailWithHash(email) {
  const [rows] = await pool.query(
    'SELECT id, name, email, color, password_hash FROM users WHERE email = ?',
    [email],
  );
  return rows[0] || null;
}

/**
 * Inserts a new user record.
 * @param {{id: string, name: string, email: string, color: string, passwordHash: string}} user
 * @returns {Promise<void>}
 */
export async function insertUser({ id, name, email, color, passwordHash }) {
  await pool.query(
    'INSERT INTO users (id, name, email, color, password_hash) VALUES (?, ?, ?, ?, ?)',
    [id, name, email, color, passwordHash],
  );
}

/**
 * Inserts a hashed session token with expiration timestamp.
 * @param {string} tokenHash
 * @param {string} userId
 * @param {number} expiresAt
 * @returns {Promise<void>}
 */
export async function insertSession(tokenHash, userId, expiresAt) {
  await pool.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    [tokenHash, userId, expiresAt],
  );
}

/**
 * Deletes a session by its SHA-256 token hash.
 * @param {string} tokenHash
 * @returns {Promise<void>}
 */
export async function deleteSessionByHash(tokenHash) {
  await pool.query('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
}
