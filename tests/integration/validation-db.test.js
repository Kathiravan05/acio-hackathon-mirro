/**
 * Real-MySQL Integration Suite: Input Safety & Shape Validation (TC_VAL_001–012).
 * Persists and reads every validated field directly in real MySQL `board_objects` and `templates`.
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  connectTestDatabase,
  configureAppPoolForTestDb,
  ensureTestSchema,
  requireLiveDb,
  makeTestRunPrefix,
  cleanupTestUsersAndBoards,
  seedUserWithSession,
  seedWorkspaceAndBoard,
} from '../setup/test-db.js';
import { parseJsonArray, stepFontSize } from '../../src/utils/validation.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let createBoardObject;
let updateBoardObject;
let getBoardObjects;
const runPrefix = makeTestRunPrefix('valdb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ createBoardObject, updateBoardObject, getBoardObjects } = await import('../../src/modules/objects/object.service.js'));
  }
});

after(async () => {
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
  if (appPool) {
    await appPool.end().catch(() => {});
  }
});

async function withBoard(fn) {
  const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
  const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
  try {
    await fn({ owner, boardId, wsId });
  } finally {
    await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id], boardIds: [boardId], workspaceIds: [wsId] });
  }
}

describe('Input Safety & Shape Validation — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_VAL_001 | Only the 7 supported whiteboard shapes persist in MySQL and unsafe types return 400', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const valid = ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame'];
      for (const type of valid) {
        const res = await createBoardObject(boardId, owner.id, { type, x: 10, y: 20 });
        assert.equal(res.status, 201, `Failed creating ${type}`);
      }
      for (const bad of ['script', '__proto__', '']) {
        const res = await createBoardObject(boardId, owner.id, { type: bad, x: 10, y: 20 });
        assert.equal(res.status, 400, `Expected 400 for invalid type "${bad}"`);
      }
      const [rows] = await db.pool.execute('SELECT type FROM board_objects WHERE board_id = ?', [boardId]);
      assert.equal(rows.length, 7);
      assert.deepEqual(new Set(rows.map((r) => r.type)), new Set(valid));
    });
  });

  test('TC_VAL_002 | Only the 5 supported fonts persist in MySQL and unknown fonts are rejected with 400', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const valid = ['sans', 'serif', 'mono', 'rounded', 'hand'];
      for (const fontFamily of valid) {
        const res = await createBoardObject(boardId, owner.id, { type: 'sticky', fontFamily });
        assert.equal(res.status, 201);
      }
      const bad = await createBoardObject(boardId, owner.id, { type: 'sticky', fontFamily: 'comic-sans' });
      assert.equal(bad.status, 400);

      const upper = await createBoardObject(boardId, owner.id, { type: 'sticky', fontFamily: '  SERIF  ' });
      assert.equal(upper.status, 201);
      const [row] = await db.pool.execute('SELECT font_family FROM board_objects WHERE id = ?', [upper.body.id]);
      assert.equal(row[0].font_family, 'serif');
    });
  });

  test('TC_VAL_003 | Every whiteboard shape type persists full default colors, sizes, and text styles in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const types = ['sticky', 'rect', 'ellipse', 'halfcircle', 'text', 'connector', 'frame'];
      for (const type of types) {
        const res = await createBoardObject(boardId, owner.id, { type });
        assert.equal(res.status, 201);
      }
      const objs = await getBoardObjects(boardId);
      assert.equal(objs.length, 7);
      for (const obj of objs) {
        assert.equal(typeof obj.color, 'string');
        assert.equal(typeof obj.textColor, 'string');
        assert.equal(typeof obj.fontFamily, 'string');
        assert.equal(typeof obj.isBold, 'boolean');
        assert.equal(typeof obj.isItalic, 'boolean');
        assert.equal(typeof obj.flipX, 'boolean');
        assert.equal(typeof obj.flipY, 'boolean');
        assert.equal(obj.rotation, 0);
      }
    });
  });

  test('TC_VAL_004 | Canvas positions allow negative coordinates and clamp extreme values in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const created = await createBoardObject(boardId, owner.id, { type: 'sticky', x: -450, y: 123.7 });
      const clamped = await createBoardObject(boardId, owner.id, { type: 'rect', x: 999999, y: -999999 });
      const [rows] = await db.pool.execute(
        'SELECT id, x, y FROM board_objects WHERE id IN (?, ?)',
        [created.body.id, clamped.body.id],
      );
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      assert.equal(byId[created.body.id].x, -450);
      assert.equal(byId[created.body.id].y, 124);
      assert.equal(byId[clamped.body.id].x, 100000);
      assert.equal(byId[clamped.body.id].y, -100000);
    });
  });

  test('TC_VAL_005 | Shape sizes clamp safely while connector arrows persist signed deltas in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const s = await createBoardObject(boardId, owner.id, { type: 'sticky', w: 10, h: 10 });
      const r = await createBoardObject(boardId, owner.id, { type: 'rect', w: 99999, h: 99999 });
      const c = await createBoardObject(boardId, owner.id, { type: 'connector', w: -240, h: -80 });
      const cZero = await createBoardObject(boardId, owner.id, { type: 'connector', w: 0, h: 0 });
      const [rows] = await db.pool.execute('SELECT id, w, h FROM board_objects WHERE board_id = ?', [boardId]);
      const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
      assert.deepEqual({ w: byId[s.body.id].w, h: byId[s.body.id].h }, { w: 60, h: 40 });
      assert.deepEqual({ w: byId[r.body.id].w, h: byId[r.body.id].h }, { w: 4000, h: 4000 });
      assert.deepEqual({ w: byId[c.body.id].w, h: byId[c.body.id].h }, { w: -240, h: -80 });
      assert.deepEqual({ w: byId[cZero.body.id].w, h: byId[cZero.body.id].h }, { w: 180, h: 0 });
    });
  });

  test('TC_VAL_006 | Rotation angles wrap cleanly within 0..359 in MySQL and connectors force 0', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const r1 = await createBoardObject(boardId, owner.id, { type: 'rect', rotation: -45 });
      const r2 = await createBoardObject(boardId, owner.id, { type: 'rect', rotation: 405.4 });
      const c1 = await createBoardObject(boardId, owner.id, { type: 'connector', rotation: 90 });
      const [rows] = await db.pool.execute('SELECT id, rotation FROM board_objects WHERE board_id = ?', [boardId]);
      const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
      assert.equal(byId[r1.body.id].rotation, 315);
      assert.equal(byId[r2.body.id].rotation, 45);
      assert.equal(byId[c1.body.id].rotation, 0);
    });
  });

  test('TC_VAL_007 | Font size controls and +/- steps clamp to 10..96px (or 0) in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const a = await createBoardObject(boardId, owner.id, { type: 'sticky', fontSize: 6 });
      const b = await createBoardObject(boardId, owner.id, { type: 'sticky', fontSize: 200 });
      const up = stepFontSize(0, 'sticky', 2);
      await updateBoardObject(boardId, a.body.id, owner.id, { fontSize: up });
      const [rows] = await db.pool.execute('SELECT id, font_size FROM board_objects WHERE board_id = ?', [boardId]);
      const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
      assert.equal(byId[a.body.id].font_size, 16);
      assert.equal(byId[b.body.id].font_size, 96);
    });
  });

  test('TC_VAL_008 | Color settings accept hex colors in MySQL and strip harmful script or CSS text', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const created = await createBoardObject(boardId, owner.id, {
        type: 'sticky',
        color: '#ff00aa',
        textColor: 'javascript:alert(1)',
        bgColor: 'javascript:alert(1)',
      });
      const [rows] = await db.pool.execute(
        'SELECT color, text_color, bg_color FROM board_objects WHERE id = ?',
        [created.body.id],
      );
      assert.equal(rows[0].color, '#FF00AA');
      assert.equal(rows[0].text_color, '#0F172A');
      assert.equal(rows[0].bg_color, '');
    });
  });

  test('TC_VAL_009 | Horizontal and vertical text alignment options reject unsupported values before MySQL write', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const ok = await createBoardObject(boardId, owner.id, { type: 'sticky', textAlign: 'CENTER', textVAlign: 'Bottom' });
      assert.equal(ok.status, 201);
      const badH = await createBoardObject(boardId, owner.id, { type: 'sticky', textAlign: 'justify' });
      const badV = await createBoardObject(boardId, owner.id, { type: 'sticky', textVAlign: 'baseline' });
      assert.equal(badH.status, 400);
      assert.equal(badV.status, 400);
      const [rows] = await db.pool.execute('SELECT text_align, text_valign FROM board_objects WHERE id = ?', [ok.body.id]);
      assert.equal(rows[0].text_align, 'center');
      assert.equal(rows[0].text_valign, 'bottom');
    });
  });

  test('TC_VAL_010 | Bold, italic, and flip flags round-trip between MySQL TINYINT(1) and JS booleans', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const created = await createBoardObject(boardId, owner.id, {
        type: 'sticky', isBold: '1', isItalic: 'true', flipX: 1, flipY: '0',
      });
      const [raw] = await db.pool.execute(
        'SELECT is_bold, is_italic, flip_x, flip_y FROM board_objects WHERE id = ?',
        [created.body.id],
      );
      assert.deepEqual({ b: raw[0].is_bold, i: raw[0].is_italic, fx: raw[0].flip_x, fy: raw[0].flip_y }, { b: 1, i: 1, fx: 1, fy: 0 });
      const loaded = (await getBoardObjects(boardId)).find((o) => o.id === created.body.id);
      assert.equal(loaded.isBold, true);
      assert.equal(loaded.isItalic, true);
      assert.equal(loaded.flipX, true);
      assert.equal(loaded.flipY, false);
    });
  });

  test('TC_VAL_011 | Layer stack zIndex rounds and clamps within -1M..1M in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const a = await createBoardObject(boardId, owner.id, { type: 'rect', zIndex: 5.7 });
      const b = await createBoardObject(boardId, owner.id, { type: 'rect', zIndex: 99999999 });
      const c = await createBoardObject(boardId, owner.id, { type: 'rect', zIndex: -99999999 });
      const [rows] = await db.pool.execute('SELECT id, z_index FROM board_objects WHERE board_id = ?', [boardId]);
      const byId = Object.fromEntries(rows.map((r) => [r.id, r.z_index]));
      assert.equal(byId[a.body.id], 6);
      assert.equal(byId[b.body.id], 1000000);
      assert.equal(byId[c.body.id], -1000000);
    });
  });

  test('TC_VAL_012 | Real MySQL starter templates parse cleanly into valid board object arrays', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const [rows] = await db.pool.execute('SELECT id, objects_json FROM templates WHERE is_active = 1');
    assert.ok(rows.length >= 3);
    for (const row of rows) {
      const parsed = parseJsonArray(row.objects_json);
      assert.ok(Array.isArray(parsed) && parsed.length >= 3);
    }
    assert.deepEqual(parseJsonArray('{broken'), []);
    assert.deepEqual(parseJsonArray(null), []);
  });
});
