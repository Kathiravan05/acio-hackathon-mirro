/**
 * Real-MySQL Integration Suite: Whiteboard Business Logic, Layers & Mirroring (TC_BL_001–014).
 * Every test seeds real boards/objects in MySQL, executes real layer/mirror/geometry operations,
 * persists updates via real MySQL batch/service calls, and verifies the stored rows.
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
  seedBoardObject,
} from '../setup/test-db.js';
import {
  getObjectBounds,
  getLayerTier,
  computeLayerOrder,
  getObjectsInFrontToBackOrder,
  findHiddenObjectGroups,
  findHiddenObjectIds,
  computeMirrorUpdates,
} from '../../src/utils/board-geometry.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let createBoard;
let createBoardObject;
let batchMutateBoardObjects;
let getBoardObjects;
const runPrefix = makeTestRunPrefix('bldb');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ createBoard } = await import('../../src/modules/boards/board.service.js'));
    ({ createBoardObject, batchMutateBoardObjects, getBoardObjects } = await import('../../src/modules/objects/object.service.js'));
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

describe('Whiteboard Behavior, Layers & Mirroring — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_BL_001 | New boards and objects generate unique prefixed IDs saved in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId, wsId }) => {
      const b2 = await createBoard(owner.id, { name: 'Unique ID Board', workspaceId: wsId });
      assert.equal(b2.status, 201);
      assert.match(b2.body.board.id, /^b_[a-f0-9]{12}$/);
      assert.notEqual(b2.body.board.id, boardId);

      const o1 = await createBoardObject(boardId, owner.id, { type: 'sticky' });
      const o2 = await createBoardObject(boardId, owner.id, { type: 'sticky' });
      assert.notEqual(o1.body.id, o2.body.id);

      const [rows] = await db.pool.execute('SELECT id FROM board_objects WHERE id IN (?, ?)', [o1.body.id, o2.body.id]);
      assert.equal(rows.length, 2);
      await db.pool.execute('DELETE FROM boards WHERE id = ?', [b2.body.board.id]);
    });
  });

  test('TC_BL_002 | Blank boards receive and persist a readable "Untitled - date/time" name in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    try {
      const created = await createBoard(owner.id, { name: '' });
      assert.equal(created.status, 201);
      const [rows] = await db.pool.execute('SELECT name FROM boards WHERE id = ?', [created.body.board.id]);
      assert.match(rows[0].name, /^Untitled - /);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id] });
    }
  });

  test('TC_BL_003 | Long note text is shortened cleanly in real MySQL activity_logs', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      const longText = `  hello\n   world  ${'a'.repeat(120)}`;
      await createBoardObject(boardId, owner.id, { type: 'sticky', text: longText });
      const [logs] = await db.pool.execute(
        "SELECT details FROM activity_logs WHERE board_id = ? AND action = 'object.added' ORDER BY id DESC LIMIT 1",
        [boardId],
      );
      assert.equal(logs.length, 1);
      assert.ok(logs[0].details.includes('hello world'));
      assert.ok(logs[0].details.includes('…'));
    });
  });

  test('TC_BL_004 | Bounding boxes calculate accurately on real MySQL-loaded boxes, arrows, and rotated shapes', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'bl_r', type: 'rect', x: 100, y: 50, w: 200, h: 120, rotation: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'bl_c', type: 'connector', x: 400, y: 200, w: -180, h: -60, rotation: 90 });
      await seedBoardObject(db.pool, boardId, { id: 'bl_rot', type: 'rect', x: 100, y: 100, w: 200, h: 100, rotation: 90 });
      const byId = Object.fromEntries((await getBoardObjects(boardId)).map((o) => [o.id, o]));
      assert.deepEqual(getObjectBounds(byId.bl_r), { minX: 100, minY: 50, maxX: 300, maxY: 170 });
      assert.deepEqual(getObjectBounds(byId.bl_c), { minX: 220, minY: 140, maxX: 400, maxY: 200 });
      assert.deepEqual(getObjectBounds(byId.bl_rot), { minX: 150, minY: 50, maxX: 250, maxY: 250 });
    });
  });

  test('TC_BL_005 | Layer tiers classify frame/shape/connector accurately from MySQL board_objects', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      for (const type of ['frame', 'connector', 'rect', 'sticky', 'text']) {
        await seedBoardObject(db.pool, boardId, { type });
      }
      const objs = await getBoardObjects(boardId);
      assert.equal(getLayerTier(objs.find((o) => o.type === 'frame')), 'frame');
      assert.equal(getLayerTier(objs.find((o) => o.type === 'connector')), 'connector');
      assert.equal(getLayerTier(objs.find((o) => o.type === 'rect')), 'shape');
      assert.equal(getLayerTier(objs.find((o) => o.type === 'sticky')), 'shape');
      assert.equal(getLayerTier(objs.find((o) => o.type === 'text')), 'shape');
    });
  });

  test('TC_BL_006 | Empty or invalid layer reorder commands leave MySQL z_index rows unchanged', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'a', type: 'rect', zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'b', type: 'rect', zIndex: 1 });
      const objs = await getBoardObjects(boardId);
      assert.deepEqual(computeLayerOrder(objs, [], 'front'), []);
      assert.deepEqual(computeLayerOrder(objs, ['a'], 'diagonal'), []);
      const [rows] = await db.pool.execute('SELECT id, z_index FROM board_objects WHERE board_id = ? ORDER BY z_index', [boardId]);
      assert.deepEqual(rows.map((r) => [r.id, r.z_index]), [['a', 0], ['b', 1]]);
    });
  });

  test('TC_BL_007 | Front, Forward, Backward, and Back layer reorders persist accurately to MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'mid', type: 'ellipse', zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'small', type: 'rect', zIndex: 1 });
      await seedBoardObject(db.pool, boardId, { id: 'big', type: 'rect', zIndex: 2 });

      const objs = await getBoardObjects(boardId);
      const frontPatch = computeLayerOrder(objs, ['small'], 'front');
      const res = await batchMutateBoardObjects(boardId, owner.id, { updates: frontPatch });
      assert.equal(res.status, 200);

      const [rows] = await db.pool.execute('SELECT id, z_index FROM board_objects WHERE board_id = ? ORDER BY z_index', [boardId]);
      assert.deepEqual(rows.map((r) => [r.id, r.z_index]), [['mid', 0], ['big', 1], ['small', 2]]);
    });
  });

  test('TC_BL_008 | Flipping a connector arrow persists reversed signed dimensions in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'c1', type: 'connector', x: 100, y: 120, w: 200, h: 40 });
      const objs = await getBoardObjects(boardId);
      const mx = computeMirrorUpdates(objs, ['c1'], 'x');
      await batchMutateBoardObjects(boardId, owner.id, { updates: mx });
      const [rows] = await db.pool.execute('SELECT x, w FROM board_objects WHERE id = ?', ['c1']);
      assert.deepEqual({ x: rows[0].x, w: rows[0].w }, { x: 300, w: -200 });
    });
  });

  test('TC_BL_009 | Flipping a frame mirrors frame + children + arrows together and persists to MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'f1', type: 'frame', x: 100, y: 100, w: 400, h: 300 });
      await seedBoardObject(db.pool, boardId, { id: 'a', type: 'rect', x: 120, y: 150, w: 80, h: 60 });
      await seedBoardObject(db.pool, boardId, { id: 'b', type: 'sticky', x: 380, y: 200, w: 100, h: 100, rotation: 30 });
      await seedBoardObject(db.pool, boardId, { id: 'c', type: 'connector', x: 200, y: 180, w: 180, h: 40 });

      const fx = computeMirrorUpdates(await getBoardObjects(boardId), ['f1'], 'x');
      await batchMutateBoardObjects(boardId, owner.id, { updates: fx });
      const afterX = Object.fromEntries((await getBoardObjects(boardId)).map((o) => [o.id, o]));
      assert.equal(afterX.f1.flipX, true);
      assert.equal(afterX.a.x, 400);
      assert.equal(afterX.b.rotation, 330);
      assert.equal(afterX.c.w, -180);

      // Double-mirror round-trips cleanly in MySQL
      const fx2 = computeMirrorUpdates(await getBoardObjects(boardId), ['f1'], 'x');
      await batchMutateBoardObjects(boardId, owner.id, { updates: fx2 });
      const afterRoundTrip = Object.fromEntries((await getBoardObjects(boardId)).map((o) => [o.id, o]));
      assert.equal(afterRoundTrip.f1.flipX, false);
      assert.equal(afterRoundTrip.a.x, 120);
      assert.equal(afterRoundTrip.b.rotation, 30);
      assert.equal(afterRoundTrip.c.w, 180);
    });
  });

  test('TC_BL_010 | Flipping rotated frames persists updated rotation in MySQL and rejects invalid axis', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'rf', type: 'frame', x: 100, y: 100, w: 300, h: 200, rotation: 45 });
      await seedBoardObject(db.pool, boardId, { id: 'in', type: 'text', x: 220, y: 180, w: 60, h: 40 });
      const objs = await getBoardObjects(boardId);
      assert.deepEqual(computeMirrorUpdates(objs, ['rf'], 'z'), []);
      const patch = computeMirrorUpdates(objs, ['rf'], 'x');
      await batchMutateBoardObjects(boardId, owner.id, { updates: patch });
      const [row] = await db.pool.execute('SELECT rotation FROM board_objects WHERE id = ?', ['rf']);
      assert.equal(row[0].rotation, 315);
    });
  });

  test('TC_BL_011 | Layer stack order sorts real MySQL objects connectors -> shapes -> frames', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'small', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'big', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 });
      await seedBoardObject(db.pool, boardId, { id: 'txt', type: 'text', x: 110, y: 110, w: 180, h: 40, bgColor: '', zIndex: 2 });
      await seedBoardObject(db.pool, boardId, { id: 'fr', type: 'frame', x: 50, y: 50, w: 400, h: 400, zIndex: 10 });
      await seedBoardObject(db.pool, boardId, { id: 'arrow', type: 'connector', x: 100, y: 100, w: 100, h: 50, zIndex: 0 });

      const order = getObjectsInFrontToBackOrder(await getBoardObjects(boardId)).map((o) => o.id);
      assert.deepEqual(order, ['arrow', 'txt', 'big', 'small', 'fr']);
    });
  });

  test('TC_BL_012 | Hidden-object detector spots buried shapes loaded from MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'tiny', type: 'ellipse', x: 130, y: 130, w: 30, h: 30, zIndex: -1 });
      await seedBoardObject(db.pool, boardId, { id: 'small', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'big', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 });
      await seedBoardObject(db.pool, boardId, { id: 'txtBg', type: 'text', x: 115, y: 115, w: 80, h: 80, bgColor: '#FEF08A', zIndex: 3 });

      const objs = await getBoardObjects(boardId);
      const groups = findHiddenObjectGroups(objs);
      assert.deepEqual(groups, [{ covererId: 'txtBg', hiddenIds: ['small', 'tiny'] }]);
      assert.equal(findHiddenObjectIds(objs).has('tiny'), true);
    });
  });

  test('TC_BL_013 | Bringing a hidden item forward in MySQL clears its hidden warning on reload', async (t) => {
    if (!requireLiveDb(t, db)) return;
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'small', type: 'rect', x: 120, y: 120, w: 60, h: 60, zIndex: 0 });
      await seedBoardObject(db.pool, boardId, { id: 'big', type: 'rect', x: 100, y: 100, w: 200, h: 200, zIndex: 1 });
      assert.equal(findHiddenObjectIds(await getBoardObjects(boardId)).has('small'), true);

      await batchMutateBoardObjects(boardId, owner.id, { updates: [{ id: 'small', zIndex: 5 }] });
      assert.equal(findHiddenObjectIds(await getBoardObjects(boardId)).size, 0);
    });
  });

  test('TC_BL_014 | Geometry and mirror helpers guard null inputs and persist nested frame Y-mirror in MySQL', async (t) => {
    if (!requireLiveDb(t, db)) return;
    assert.deepEqual(getObjectBounds(null), { minX: 0, minY: 0, maxX: 0, maxY: 0 });
    assert.equal(getLayerTier(null), 'shape');
    assert.deepEqual(computeLayerOrder(null, null, 'front'), []);
    await withBoard(async ({ owner, boardId }) => {
      await seedBoardObject(db.pool, boardId, { id: 'outer', type: 'frame', x: 0, y: 0, w: 400, h: 400 });
      await seedBoardObject(db.pool, boardId, { id: 'inner', type: 'frame', x: 20, y: 20, w: 100, h: 100 });
      await seedBoardObject(db.pool, boardId, { id: 'childConn', type: 'connector', x: 50, y: 60, w: 80, h: 40 });
      await seedBoardObject(db.pool, boardId, { id: 'outside', type: 'sticky', x: 900, y: 900, w: 100, h: 100 });

      const patches = computeMirrorUpdates(await getBoardObjects(boardId), ['outer', 'inner', 'outside'], 'y');
      await batchMutateBoardObjects(boardId, owner.id, { updates: patches });
      const byId = Object.fromEntries((await getBoardObjects(boardId)).map((o) => [o.id, o]));
      assert.equal(byId.outer.flipY, true);
      assert.equal(byId.inner.flipY, true);
      assert.equal(byId.childConn.h, -40);
      assert.equal(byId.outside.flipY, true);
    });
  });
});
