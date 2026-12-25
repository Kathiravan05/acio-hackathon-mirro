/**
 * Authentication input validation helpers.
 * @module modules/authentication/auth.validation
 */

/**
 * Validates and normalizes registration payload fields.
 * @param {object} body
 * @returns {{error?: string, value?: {name: string, email: string, password: string}}}
 */
export function validateSignupInput(body) {
  const name = String(body?.name || '').trim().slice(0, 120);
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');

  if (!name || !email || !email.includes('@') || password.length < 6) {
    return {
      error: 'Name, valid email, and password (min 6 characters) are required.',
    };
  }
  return { value: { name, email, password } };
}

/**
 * Validates and normalizes login payload fields.
 * @param {object} body
 * @returns {{error?: string, value?: {email: string, password: string}}}
 */
export function validateLoginInput(body) {
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');

  if (!email || !password) {
    return { error: 'Email and password are required.' };
  }
  return { value: { email, password } };
}
