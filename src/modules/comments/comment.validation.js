/**
 * Validation & mention parsing helpers for M5 threaded board comments.
 * Strictly validates every @mention against current board_members so non-members
 * cannot be notified and account existence is never leaked.
 * @module modules/comments/comment.validation
 */

export const MAX_COMMENT_LENGTH = 2000;
export const MAX_MENTIONS_PER_COMMENT = 20;
export const ALL_MENTION_TOKENS = new Set(['all', 'everyone']);

/**
 * Normalizes and validates comment text.
 * @param {unknown} rawBody
 * @returns {{error?: string, value?: string}}
 */
export function sanitizeCommentBody(rawBody) {
  const trimmed = String(rawBody ?? '').replace(/\r\n/g, '\n').trim();
  if (!trimmed) {
    return { error: 'Comment text cannot be empty.' };
  }
  if (trimmed.length > MAX_COMMENT_LENGTH) {
    return { error: `Comment must be ${MAX_COMMENT_LENGTH} characters or fewer.` };
  }
  return { value: trimmed };
}

/**
 * Clamps optional canvas pin coordinates safely.
 * @param {unknown} rawX
 * @param {unknown} rawY
 * @returns {{anchorX: number|null, anchorY: number|null}}
 */
export function sanitizeAnchorCoords(rawX, rawY) {
  const hasX = rawX !== null && rawX !== undefined && rawX !== '';
  const hasY = rawY !== null && rawY !== undefined && rawY !== '';
  if (!hasX || !hasY) return { anchorX: null, anchorY: null };
  const x = Number(rawX);
  const y = Number(rawY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { anchorX: null, anchorY: null };
  return {
    anchorX: Math.max(-100000, Math.min(100000, Math.round(x))),
    anchorY: Math.max(-100000, Math.min(100000, Math.round(y))),
  };
}

/**
 * Extracts raw @mention tokens from comment text (supports @email@domain.com and @handle).
 * Avoids matching embedded email addresses like "hello@example.com".
 *
 * @param {string} text
 * @returns {Array<string>}
 */
export function extractMentionTokens(text) {
  const source = String(text || '');
  const tokens = [];
  const seen = new Set();
  // Match "@" at start or preceded by whitespace / opening punctuation
  const regex = /(?:^|[\s(\[{])@([A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|[A-Za-z0-9._-]+)/g;
  let match;
  while ((match = regex.exec(source)) !== null) {
    const raw = match[1].replace(/[.,!?;:)\]}]+$/, '');
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tokens.push(raw);
    if (tokens.length >= MAX_MENTIONS_PER_COMMENT) break;
  }
  return tokens;
}

/**
 * Generates compact match handles for a board member (email, local-part, full name without spaces, first name).
 * @param {{name?: string, email?: string}} member
 * @returns {Set<string>}
 */
function getMemberMatchKeys(member) {
  const keys = new Set();
  const email = String(member?.email || '').trim().toLowerCase();
  if (email) {
    keys.add(email);
    const local = email.split('@')[0];
    if (local) keys.add(local);
  }
  const name = String(member?.name || '').trim().toLowerCase();
  if (name) {
    keys.add(name);
    keys.add(name.replace(/\s+/g, ''));
    keys.add(name.replace(/\s+/g, '.'));
    keys.add(name.replace(/\s+/g, '_'));
    const cleanHandle = name
      .replace(/\s+/g, '.')
      .replace(/[^a-z0-9._-]/g, '')
      .replace(/\.{2,}/g, '.')
      .replace(/^[._-]+|[._-]+$/g, '');
    if (cleanHandle) keys.add(cleanHandle);
    const first = name.split(/\s+/)[0];
    if (first) keys.add(first);
  }
  return keys;
}

/**
 * Matches extracted @mention tokens strictly against current board members.
 * Supports `@all` / `@everyone` to notify all other members on the current board.
 * - Rejects unknown tokens (`invalidMentions`) without leaking external accounts.
 * - Rejects self-mentions (`selfMentions`) when `actorId` is provided.
 * - Flags duplicate-name handles (`ambiguousMentions`) so callers prompt for email.
 *
 * @param {string} text
 * @param {Array<{id: string, name: string, email: string, color?: string, role?: string}>} boardMembers
 * @param {{actorId?: string|null}} [options]
 * @returns {{validUsers: Array<object>, invalidMentions: Array<string>, selfMentions: Array<string>, ambiguousMentions: Array<string>, mentionedAll: boolean}}
 */
export function resolveMentionsAgainstMembers(text, boardMembers = [], { actorId = null } = {}) {
  const tokens = extractMentionTokens(text);
  if (tokens.length === 0) {
    return {
      validUsers: [],
      invalidMentions: [],
      selfMentions: [],
      ambiguousMentions: [],
      mentionedAll: false,
    };
  }

  const memberIndex = (boardMembers || []).map((m) => ({
    member: m,
    keys: getMemberMatchKeys(m),
  }));

  const actorKey = actorId ? String(actorId) : null;
  const validById = new Map();
  const invalidMentions = [];
  const selfMentions = [];
  const ambiguousMentions = [];
  let mentionedAll = false;

  for (const token of tokens) {
    const key = token.toLowerCase();
    if (ALL_MENTION_TOKENS.has(key)) {
      mentionedAll = true;
      for (const entry of memberIndex) {
        const mid = entry.member?.id ? String(entry.member.id) : null;
        if (!mid) continue;
        if (actorKey && mid === actorKey) continue;
        validById.set(entry.member.id, entry.member);
      }
      continue;
    }

    // Prefer exact email match first (always unique per account)
    const exactEmail = memberIndex.find((entry) => String(entry.member?.email || '').trim().toLowerCase() === key);
    if (exactEmail) {
      if (actorKey && String(exactEmail.member.id) === actorKey) {
        selfMentions.push(token);
      } else {
        validById.set(exactEmail.member.id, exactEmail.member);
      }
      continue;
    }

    // Next check name/handle matches across all board members
    const matches = memberIndex.filter((entry) => entry.keys.has(key));
    if (matches.length === 0) {
      invalidMentions.push(token);
    } else if (matches.length > 1) {
      ambiguousMentions.push(token);
    } else if (actorKey && String(matches[0].member.id) === actorKey) {
      selfMentions.push(token);
    } else {
      validById.set(matches[0].member.id, matches[0].member);
    }
  }

  return {
    validUsers: [...validById.values()],
    invalidMentions,
    selfMentions,
    ambiguousMentions,
    mentionedAll,
  };
}
