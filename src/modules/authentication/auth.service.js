/**
 * Authentication business logic.
 * @module modules/authentication/auth.service
 */
import { SESSION_MS, USER_COLORS } from '../../config/env.js';
import {
  makeId,
  makeToken,
  hashToken,
  hashPassword,
  verifyPassword,
  parseBearer,
} from '../../utils/crypto.js';
import { logUserAudit } from '../../utils/logger.js';
import { ensureDefaultWorkspace } from '../workspaces/workspace.service.js';
import { listUserBoards } from '../boards/board.model.js';
import { validateSignupInput, validateLoginInput } from './auth.validation.js';
import {
  userEmailExists,
  findUserByEmailWithHash,
  insertUser,
  insertSession,
  deleteSessionByHash,
} from './auth.model.js';

/**
 * Registers a new user, provisions a session and default workspace, and writes an audit event.
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function signupUser(body) {
  const { error, value } = validateSignupInput(body);
  if (error) {
    return { status: 400, body: { error } };
  }

  if (await userEmailExists(value.email)) {
    return { status: 409, body: { error: 'An account with this email already exists.' } };
  }

  const userId = makeId('u');
  const color = USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
  const passwordHash = await hashPassword(value.password);

  await insertUser({ id: userId, name: value.name, email: value.email, color, passwordHash });

  const token = makeToken();
  await insertSession(hashToken(token), userId, Date.now() + SESSION_MS);
  await ensureDefaultWorkspace(userId);
  await logUserAudit(userId, null, 'auth.signup', `Signed up (${value.email})`);

  return {
    status: 201,
    body: {
      token,
      user: { id: userId, name: value.name, email: value.email, color },
    },
  };
}

/**
 * Authenticates an existing user with salted scrypt password verification.
 * @param {object} body
 * @returns {Promise<{status: number, body: object}>}
 */
export async function loginUser(body) {
  const { error, value } = validateLoginInput(body);
  if (error) {
    return { status: 400, body: { error } };
  }

  const user = await findUserByEmailWithHash(value.email);
  if (!user || !(await verifyPassword(value.password, user.password_hash))) {
    await logUserAudit(user ? user.id : null, null, 'auth.login_failed', `Failed login attempt (${value.email})`);
    return { status: 401, body: { error: 'Invalid email or password.' } };
  }

  const token = makeToken();
  await insertSession(hashToken(token), user.id, Date.now() + SESSION_MS);
  await logUserAudit(user.id, null, 'auth.login', 'Signed in');

  return {
    status: 200,
    body: {
      token,
      user: { id: user.id, name: user.name, email: user.email, color: user.color },
    },
  };
}

/**
 * Revokes the current user's session token and logs the sign-out event.
 * @param {object} req
 * @returns {Promise<{status: number, body: object}>}
 */
export async function logoutUser(req) {
  const tokenHash = req.tokenHash || (() => {
    const token = parseBearer(req.headers.authorization);
    return token ? hashToken(token) : null;
  })();
  if (tokenHash) {
    await deleteSessionByHash(tokenHash);
  }
  await logUserAudit(req.user.id, null, 'auth.logout', 'Signed out');
  return { status: 200, body: { ok: true } };
}

/**
 * Loads the current authenticated user's profile, workspaces, and accessible boards.
 * @param {object} user
 * @returns {Promise<object>}
 */
export async function getCurrentSessionProfile(user) {
  const workspaces = await ensureDefaultWorkspace(user.id);
  const boards = await listUserBoards(user.id);
  return { user, workspaces, boards };
}
