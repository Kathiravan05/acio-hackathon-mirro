/**
 * WebSocket authentication and per-board RBAC verification helpers.
 * Reuses Mirro's SHA-256 session token lookup and board_members role check.
 * @module modules/realtime/realtime.auth
 */
import { pool } from '../../database/pool.js';
import { hasBoardRole, hashToken, parseBearer } from '../../utils/crypto.js';

const BOARD_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;

/**
 * Validates and extracts a boardId from a WebSocket request pathname (`/ws/boards/:boardId`).
 *
 * @param {string} pathname
 * @returns {string|null}
 */
export function parseBoardSocketPath(pathname) {
  const match = String(pathname || '').match(/^\/ws\/boards\/([^/]+)$/);
  if (!match) return null;
  let boardId;
  try {
    boardId = decodeURIComponent(match[1]).trim();
  } catch {
    return null;
  }
  return BOARD_ID_RE.test(boardId) ? boardId : null;
}

/**
 * Extracts a raw Bearer session token from HTTP headers or the `?token=` query string.
 * Browser WebSockets cannot attach custom Authorization headers, so query token is supported.
 *
 * @param {import('http').IncomingMessage} req
 * @param {URL} parsedUrl
 * @returns {string|null}
 */
export function extractSocketToken(req, parsedUrl) {
  const fromHeader = parseBearer(req?.headers?.authorization);
  if (fromHeader) return fromHeader;
  const fromQuery = String(parsedUrl?.searchParams?.get('token') || '').trim();
  return fromQuery || null;
}

async function authenticateSession(req, parsedUrl) {
  const token = extractSocketToken(req, parsedUrl);
  if (!token) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }

  const tokenHash = hashToken(token);
  const [sessionRows] = await pool.execute(
    `SELECT u.id, u.name, u.email, u.color, s.expires_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`,
    [tokenHash],
  );
  const sessionRow = sessionRows[0];
  if (!sessionRow || Number(sessionRow.expires_at) < Date.now()) {
    return { ok: false, status: 401, error: 'Invalid or expired session' };
  }

  return {
    ok: true,
    user: {
      id: sessionRow.id,
      name: sessionRow.name,
      email: sessionRow.email,
      color: sessionRow.color,
    },
  };
}

/**
 * Authenticates a user-scoped WebSocket upgrade request (`/ws/notifications`) without board checks.
 *
 * @param {import('http').IncomingMessage} req
 * @param {URL} parsedUrl
 * @returns {Promise<{ok: true, user: object} | {ok: false, status: number, error: string}>}
 */
export async function authenticateUserSocket(req, parsedUrl) {
  return authenticateSession(req, parsedUrl);
}

/**
 * Authenticates a WebSocket upgrade request and checks per-board membership in MySQL.
 *
 * @param {import('http').IncomingMessage} req
 * @param {URL} parsedUrl
 * @param {string} boardId
 * @returns {Promise<{ok: true, user: object, boardId: string, role: string} | {ok: false, status: number, error: string}>}
 */
export async function authenticateBoardSocket(req, parsedUrl, boardId) {
  const token = extractSocketToken(req, parsedUrl);
  if (!token) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }

  const tokenHash = hashToken(token);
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
    return { ok: false, status: 401, error: 'Invalid or expired session' };
  }

  const role = row.board_role;
  if (!role || !hasBoardRole(role, 'viewer')) {
    return { ok: false, status: 403, error: 'No access to this board' };
  }

  return {
    ok: true,
    boardId,
    role,
    user: {
      id: row.id,
      name: row.name,
      email: row.email,
      color: row.color,
    },
  };
}
