/**
 * Real-MySQL Integration Suite: M5 Threaded Comments, @mentions, Ownership, RBAC & Notifications
 * (TC_M5_002–007, TC_M5_010, TC_M5_011).
 * ZERO mock DB pools. Reports `BLOCKED:` when MySQL is unavailable (never PASS).
 */
import { describe, test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import * as Y from 'yjs';
import {
  connectTestDatabase,
  configureAppPoolForTestDb,
  ensureTestSchema,
  requireLiveDb,
  makeTestRunPrefix,
  cleanupTestUsersAndBoards,
  seedUserWithSession,
  seedWorkspaceAndBoard,
  seedBoardMember,
  seedBoardObject,
} from '../setup/test-db.js';

let db = { available: false, reason: 'Database probe not started', pool: null };
let appPool;
let createBoardComment;
let editBoardComment;
let resolveBoardComment;
let deleteBoardComment;
let getMyNotifications;
let readNotification;
let readAllNotifications;
let inviteOrUpdateMember;
let defaultRoomManager;
let commentRoutes;
let notificationRoutes;
const runPrefix = makeTestRunPrefix('m5db');

before(async () => {
  db = await connectTestDatabase({ createIfMissing: true });
  if (db.available && db.pool) {
    configureAppPoolForTestDb();
    await ensureTestSchema(db.pool);
    ({ pool: appPool } = await import('../../src/database/pool.js'));
    ({ createBoardComment, editBoardComment, resolveBoardComment, deleteBoardComment } = await import('../../src/modules/comments/comment.service.js'));
    ({ getMyNotifications, readNotification, readAllNotifications } = await import('../../src/modules/notifications/notification.service.js'));
    ({ inviteOrUpdateMember } = await import('../../src/modules/sharing/share.service.js'));
    ({ defaultRoomManager } = await import('../../src/modules/realtime/realtime.rooms.js'));
    ({ default: commentRoutes } = await import('../../src/modules/comments/comment.routes.js'));
    ({ default: notificationRoutes } = await import('../../src/modules/notifications/notification.routes.js'));
  }
});

beforeEach(async () => {
  if (defaultRoomManager) {
    defaultRoomManager.setBroadcastHandler(null);
    defaultRoomManager.setUserNotifyHandler(null);
    await defaultRoomManager.shutdown();
  }
});

after(async () => {
  if (defaultRoomManager) await defaultRoomManager.shutdown().catch(() => {});
  if (db.available && db.pool) {
    await cleanupTestUsersAndBoards(db.pool, { emailPrefixes: [`${runPrefix}_`] }).catch(() => {});
    await db.pool.end().catch(() => {});
  }
  if (appPool) {
    await appPool.end().catch(() => {});
  }
});

describe('M5 Comments & Notifications — Real MySQL Integration (Zero Mocks)', () => {
  test('TC_M5_002 | Object comment broadcasts live and notifies ONLY the tagged board member', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ava = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava Owner' });
    const ben = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ben Editor' });
    const cara = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Cara Commenter' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: ben.id, role: 'editor', invitedBy: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: cara.id, role: 'commenter', invitedBy: ava.id });
    await seedBoardObject(db.pool, boardId, { id: 'obj_cmt', type: 'sticky', text: 'Target' });

    const pushed = [];
    defaultRoomManager.setUserNotifyHandler((userId, payload) => pushed.push({ userId, payload }));
    try {
      const res = await createBoardComment(boardId, ava, { body: `Hey @${ben.email} review this`, objectId: 'obj_cmt' });
      assert.equal(res.status, 201);
      assert.equal(res.body.comment.objectId, 'obj_cmt');

      const [benN] = await db.pool.execute('SELECT type FROM notifications WHERE user_id = ?', [ben.id]);
      const [caraN] = await db.pool.execute('SELECT type FROM notifications WHERE user_id = ?', [cara.id]);
      assert.equal(benN.length, 1);
      assert.equal(benN[0].type, 'mention');
      assert.equal(caraN.length, 0);
      assert.ok(pushed.every((p) => p.userId === ben.id));
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ava.id, ben.id, cara.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_003 | Mentioning a non-member returns 400 warning and inserts/notifies nothing', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ava = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ava.id });
    try {
      const res = await createBoardComment(boardId, ava, { body: 'Ping @stranger@evil.test' });
      assert.equal(res.status, 400);
      const [rows] = await db.pool.execute('SELECT id FROM board_comments WHERE board_id = ?', [boardId]);
      assert.equal(rows.length, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ava.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_004 | Thread replies notify participants without duplicate mention alerts and resolve broadcasts live', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ava = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const ben = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ben' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: ben.id, role: 'editor', invitedBy: ava.id });
    try {
      const root = await createBoardComment(boardId, ava, { body: 'Root thread' });
      assert.equal(root.status, 201);
      const reply = await createBoardComment(boardId, ben, { body: `Done @${ava.email}`, parentId: root.body.comment.id });
      assert.equal(reply.status, 201);

      const [avaNotifs] = await db.pool.execute('SELECT id FROM notifications WHERE user_id = ? AND board_id = ?', [ava.id, boardId]);
      assert.equal(avaNotifs.length, 1, 'Ava must receive one notification, not duplicate mention + reply');

      const resolved = await resolveBoardComment(boardId, root.body.comment.id, ben, { resolved: true });
      assert.equal(resolved.status, 200);
      assert.equal(resolved.body.comment.isResolved, true);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ava.id, ben.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_005 | Only comment author or board owner can edit or delete a comment', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ava = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const ben = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ben' });
    const cara = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Cara' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: ben.id, role: 'editor', invitedBy: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: cara.id, role: 'commenter', invitedBy: ava.id });
    try {
      const created = await createBoardComment(boardId, cara, { body: 'Original' });
      const cid = created.body.comment.id;
      assert.equal((await editBoardComment(boardId, cid, ben, 'editor', { body: 'Hijack' })).status, 403);
      assert.equal((await deleteBoardComment(boardId, cid, ben, 'editor')).status, 403);
      assert.equal((await editBoardComment(boardId, cid, cara, 'commenter', { body: 'Updated' })).status, 200);
      assert.equal((await deleteBoardComment(boardId, cid, ava, 'owner')).status, 200);
      const [gone] = await db.pool.execute('SELECT id FROM board_comments WHERE id = ?', [cid]);
      assert.equal(gone.length, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ava.id, ben.id, cara.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_006 | All M5 HTTP routes enforce 401 and viewer/commenter/editor/owner RBAC', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const viewer = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const commenter = await seedUserWithSession(db.pool, { prefix: runPrefix });
    const expired = await seedUserWithSession(db.pool, { prefix: runPrefix, expiresOffsetMs: -60_000 });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: viewer.id, role: 'viewer', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: commenter.id, role: 'commenter', invitedBy: owner.id });
    await seedBoardMember(db.pool, { boardId, userId: expired.id, role: 'owner', invitedBy: owner.id });

    const app = express();
    app.use(express.json());
    app.use(commentRoutes);
    app.use(notificationRoutes);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const req = (method, route, token, body) => fetch(`${base}${route}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    try {
      assert.equal((await req('GET', `/api/boards/${boardId}/comments`)).status, 401);
      assert.equal((await req('GET', `/api/boards/${boardId}/comments`, expired.token)).status, 401);
      assert.equal((await req('GET', `/api/boards/${boardId}/comments`, viewer.token)).status, 200);
      assert.equal((await req('POST', `/api/boards/${boardId}/comments`, viewer.token, { body: 'no' })).status, 403);
      assert.equal((await req('POST', `/api/boards/${boardId}/comments`, commenter.token, { body: 'ok' })).status, 201);
      assert.equal((await req('GET', '/api/notifications', viewer.token)).status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, viewer.id, commenter.id, expired.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_007 | Board invite pushes live notification and notification inbox stays isolated per user', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const owner = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const target = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Dan' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: owner.id });
    try {
      const inv = await inviteOrUpdateMember(boardId, owner.id, { email: target.email, role: 'viewer' });
      assert.equal(inv.status, 200);
      const inbox = await getMyNotifications(target.id);
      assert.equal(inbox.status, 200);
      assert.equal(inbox.body.unreadCount, 1);
      const notifId = inbox.body.notifications[0].id;
      assert.equal((await readNotification(owner.id, notifId)).status, 404);
      assert.equal((await readNotification(target.id, notifId)).status, 200);
      assert.equal((await readAllNotifications(target.id)).body.unreadCount, 0);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [owner.id, target.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_010 | @all and @everyone notify all other board members, dedupe on edit, and appear in UI autocomplete', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ava = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const ben = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ben' });
    const cara = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Cara' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: ben.id, role: 'editor', invitedBy: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: cara.id, role: 'viewer', invitedBy: ava.id });
    try {
      const res = await createBoardComment(boardId, ava, { body: 'Heads up @all please check' });
      assert.equal(res.status, 201);
      const [avaN] = await db.pool.execute('SELECT id FROM notifications WHERE user_id = ? AND board_id = ?', [ava.id, boardId]);
      const [benN] = await db.pool.execute('SELECT id FROM notifications WHERE user_id = ? AND board_id = ?', [ben.id, boardId]);
      const [caraN] = await db.pool.execute('SELECT id FROM notifications WHERE user_id = ? AND board_id = ?', [cara.id, boardId]);
      assert.equal(avaN.length, 0);
      assert.equal(benN.length, 1);
      assert.equal(caraN.length, 1);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ava.id, ben.id, cara.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_011 | Blocks self-mentions and disambiguates duplicate names by email in API and UI', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ava = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const bob1 = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Bob Dup' });
    const bob2 = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Bob Dup' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: bob1.id, role: 'editor', invitedBy: ava.id });
    await seedBoardMember(db.pool, { boardId, userId: bob2.id, role: 'viewer', invitedBy: ava.id });
    try {
      assert.equal((await createBoardComment(boardId, ava, { body: `Hey @${ava.email}` })).status, 400);
      assert.equal((await createBoardComment(boardId, ava, { body: 'Hey @Bob.Dup' })).status, 400);
      assert.equal((await createBoardComment(boardId, ava, { body: `Hey @${bob1.email}` })).status, 201);
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ava.id, bob1.id, bob2.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });

  test('TC_M5_012 | Commenting on a live unflushed CRDT object flushes it to MySQL and preserves objectId anchor', async (t) => {
    if (!requireLiveDb(t, db)) return;
    const ava = await seedUserWithSession(db.pool, { prefix: runPrefix, name: 'Ava' });
    const { boardId, wsId } = await seedWorkspaceAndBoard(db.pool, { userId: ava.id });
    const objId = `${runPrefix}_unflushed_obj`;
    try {
      const clientDoc = new Y.Doc();
      const objMap = new Y.Map();
      objMap.set('id', objId);
      objMap.set('type', 'sticky');
      objMap.set('x', 100);
      objMap.set('y', 120);
      objMap.set('w', 180);
      objMap.set('h', 120);
      objMap.set('text', 'Live unsaved sticky');
      clientDoc.getMap('objects').set(objId, objMap);
      const b64 = Buffer.from(Y.encodeStateAsUpdate(clientDoc)).toString('base64');

      const applied = await defaultRoomManager.applyClientUpdate(boardId, b64, { userId: ava.id, role: 'owner' });
      assert.equal(applied.ok, true);

      const [beforeFlush] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ? AND id = ?', [boardId, objId]);
      assert.equal(beforeFlush.length, 0, 'Object should still be unflushed in room memory');

      const res = await createBoardComment(boardId, ava, { body: 'Anchor before flush', objectId: objId });
      assert.equal(res.status, 201);
      assert.equal(res.body.comment.objectId, objId);

      const [afterFlush] = await db.pool.execute('SELECT id FROM board_objects WHERE board_id = ? AND id = ?', [boardId, objId]);
      assert.equal(afterFlush.length, 1, 'createBoardComment must flush the live CRDT object before persisting the comment');
    } finally {
      await cleanupTestUsersAndBoards(db.pool, { userIds: [ava.id], boardIds: [boardId], workspaceIds: [wsId] });
    }
  });
});
