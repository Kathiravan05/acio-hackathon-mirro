// Zero-dependency unit tests using Node's built-in test runner.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_TYPES,
  ALLOWED_SHARE_ROLES,
  hasBoardRole,
  makeId,
  makeToken,
  hashToken,
  hashPassword,
  verifyPassword,
  parseBearer,
  parseJsonArray,
  clampCoord,
  formatUntitledBoardName,
  shortSnippet,
} from '../server/helpers.js';

test('hasBoardRole enforces owner > editor > commenter > viewer', () => {
  assert.equal(hasBoardRole('owner', 'owner'), true);
  assert.equal(hasBoardRole('owner', 'editor'), true);
  assert.equal(hasBoardRole('owner', 'commenter'), true);
  assert.equal(hasBoardRole('owner', 'viewer'), true);

  assert.equal(hasBoardRole('editor', 'owner'), false);
  assert.equal(hasBoardRole('editor', 'editor'), true);
  assert.equal(hasBoardRole('editor', 'viewer'), true);

  assert.equal(hasBoardRole('commenter', 'editor'), false);
  assert.equal(hasBoardRole('commenter', 'commenter'), true);
  assert.equal(hasBoardRole('commenter', 'viewer'), true);

  assert.equal(hasBoardRole('viewer', 'commenter'), false);
  assert.equal(hasBoardRole('viewer', 'viewer'), true);

  assert.equal(hasBoardRole('unknown', 'viewer'), false);
  assert.equal(hasBoardRole(undefined, 'viewer'), false);
});

test('share roles never allow owner escalation', () => {
  assert.equal(ALLOWED_SHARE_ROLES.has('owner'), false);
  assert.equal(ALLOWED_SHARE_ROLES.has('editor'), true);
  assert.equal(ALLOWED_SHARE_ROLES.has('commenter'), true);
  assert.equal(ALLOWED_SHARE_ROLES.has('viewer'), true);
});

test('ALLOWED_TYPES contains all 6 hackathon object types', () => {
  for (const type of ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']) {
    assert.equal(ALLOWED_TYPES.has(type), true);
  }
  assert.equal(ALLOWED_TYPES.has('script'), false);
});

test('makeId creates prefixed unique hex IDs', () => {
  const a = makeId('b');
  const b = makeId('b');
  assert.match(a, /^b_[a-f0-9]{12}$/);
  assert.notEqual(a, b);
});

test('makeToken and hashToken produce deterministic SHA-256 hex digest', () => {
  const token = makeToken();
  assert.ok(token.length >= 40);
  assert.notEqual(token, makeToken());

  const h1 = hashToken(token);
  const h2 = hashToken(token);
  assert.match(h1, /^[a-f0-9]{64}$/);
  assert.equal(h1, h2);
  assert.notEqual(h1, token);
});

test('hashPassword and verifyPassword use salted scrypt securely', async () => {
  const h1 = await hashPassword('secret-pass-123');
  const h2 = await hashPassword('secret-pass-123');
  assert.notEqual(h1, h2); // unique salt each time
  assert.equal(h1.length, 161); // 32-char salt + ":" + 128-char key

  assert.equal(await verifyPassword('secret-pass-123', h1), true);
  assert.equal(await verifyPassword('wrong-password', h1), false);
  assert.equal(await verifyPassword('secret-pass-123', 'malformed'), false);
  assert.equal(await verifyPassword('secret-pass-123', ''), false);
});

test('parseBearer extracts token safely', () => {
  assert.equal(parseBearer('Bearer abc123'), 'abc123');
  assert.equal(parseBearer('bearer   xyz.456  '), 'xyz.456');
  assert.equal(parseBearer('Basic abc123'), null);
  assert.equal(parseBearer('Bearer '), null);
  assert.equal(parseBearer(''), null);
  assert.equal(parseBearer(undefined), null);
});

test('parseJsonArray handles MariaDB strings, MySQL arrays, and invalid values', () => {
  assert.deepEqual(parseJsonArray([{ id: 1 }]), [{ id: 1 }]);
  assert.deepEqual(parseJsonArray('[{"type":"sticky"}]'), [{ type: 'sticky' }]);
  assert.deepEqual(parseJsonArray('{"not":"array"}'), []);
  assert.deepEqual(parseJsonArray('invalid json'), []);
  assert.deepEqual(parseJsonArray(null), []);
});

test('clampCoord allows negative coordinates and clamps extremes', () => {
  assert.equal(clampCoord(-450), -450);
  assert.equal(clampCoord(123.7), 124);
  assert.equal(clampCoord(999999), 100000);
  assert.equal(clampCoord(-999999), -100000);
  assert.equal(clampCoord('not-a-number', 80), 80);
});

test('formatUntitledBoardName produces readable default title', () => {
  const name = formatUntitledBoardName(new Date('2026-12-22T06:39:00'));
  assert.match(name, /^Untitled - Dec 22, 2026 /);
});

test('shortSnippet collapses whitespace and truncates cleanly', () => {
  assert.equal(shortSnippet('  hello\n   world  '), 'hello world');
  assert.equal(shortSnippet(''), '');
  assert.equal(shortSnippet('a'.repeat(50), 10), 'aaaaaaaaaa…');
  assert.equal(shortSnippet('short', 10), 'short');
});
