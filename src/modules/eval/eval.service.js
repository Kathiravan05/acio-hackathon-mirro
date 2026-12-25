/**
 * Automated evaluation fixture service (disabled unless ENABLE_EVAL_HOOKS=true).
 * @module modules/eval/eval.service
 */
import { pool } from '../../database/pool.js';
import { isEvalHooksEnabled, SESSION_MS, USER_COLORS } from '../../config/env.js';
import { makeId, makeToken, hashToken, hashPassword } from '../../utils/crypto.js';

/**
 * Provisions a temporary board and four role-scoped sessions for automated grading.
 * @returns {Promise<{status: number, body: object}>}
 */
export async function createEvalSession() {
  if (!isEvalHooksEnabled()) {
    return { status: 403, body: { error: 'Eval hooks are disabled.' } };
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const tag = makeId('eval');
    const roles = ['owner', 'editor', 'commenter', 'viewer'];
    const tokens = {};
    const userIds = {};
    const dummyHash = await hashPassword(makeToken());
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
    return {
      status: 201,
      body: {
        board_id: boardId,
        owner_token: tokens.owner,
        editor_token: tokens.editor,
        commenter_token: tokens.commenter,
        viewer_token: tokens.viewer,
      },
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
