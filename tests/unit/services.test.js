// Unit tests for backend services & error middleware:
// auth.service, workspace.service, board.service, object.service, eval.service, error.middleware.
// Run via: npm test  or  node --test tests/unit/services.test.js
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword } from '../../src/utils/crypto.js';
import {
  createMockRes,
  mockPoolController,
  registerMockDbHook,
  reportCase,
} from '../setup/test-setup.js';

registerMockDbHook();
const { errorMiddleware } = await import('../../src/middleware/error.middleware.js');
const { signupUser, loginUser, logoutUser } = await import('../../src/modules/authentication/auth.service.js');
const { createWorkspace, renameWorkspace, deleteWorkspace } = await import('../../src/modules/workspaces/workspace.service.js');
const { createBoard, updateBoard, updateBoardBackground, deleteBoard } = await import('../../src/modules/boards/board.service.js');
const {
  createBoardObject,
  updateBoardObject,
  deleteBoardObject,
  batchMutateBoardObjects,
} = await import('../../src/modules/objects/object.service.js');
const { createEvalSession } = await import('../../src/modules/eval/eval.service.js');

beforeEach(() => {
  mockPoolController.reset();
});

describe('Backend Services & Error Middleware Checks', () => {
  test('TC_SVC_001 | errorMiddleware returns safe 500 JSON without leaking internal stack traces', () => {
    const origError = console.error;
    const captured = [];
    console.error = (...args) => captured.push(args);
    const res = createMockRes();
    try {
      errorMiddleware(new Error('DB secret password=xyz'), {}, res, () => {});
    } finally {
      console.error = origError;
    }
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Internal server error' });
    assert.equal(captured.length, 1);
    reportCase('TC_SVC_001', 'error.middleware', 'Hide internal error details behind safe 500 JSON', 'status=500, leaked=false');
  });

  test('TC_SVC_002 | auth.service validates signup/login, blocks duplicate email & bad password, and logs out cleanly', async () => {
    const badSignup = await signupUser({ name: '', email: 'bad', password: '123' });
    assert.equal(badSignup.status, 400);

    // Duplicate email -> 409
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('SELECT id FROM users WHERE email = ?')) return [[{ id: 'u_dup' }]];
      return [[]];
    });
    const dup = await signupUser({ name: 'Ava', email: 'ava@mirro.app', password: 'Password123!' });
    assert.equal(dup.status, 409);

    // Successful signup -> 201
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('SELECT id FROM users WHERE email = ?')) return [[]];
      if (sql.includes('FROM workspaces')) return [[{ id: 'ws_1', name: 'Personal', role: 'owner' }]];
      return [{ affectedRows: 1 }];
    });
    const created = await signupUser({ name: 'Ava', email: 'new@mirro.app', password: 'Password123!' });
    assert.equal(created.status, 201);
    assert.ok(created.body.token && created.body.user.email === 'new@mirro.app');

    // Login wrong password -> 401
    const storedHash = await hashPassword('CorrectPass123!');
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM users WHERE email = ?')) {
        return [[{ id: 'u_1', name: 'Ava', email: 'new@mirro.app', color: '#2563EB', password_hash: storedHash }]];
      }
      return [{ affectedRows: 1 }];
    });
    const badLogin = await loginUser({ email: 'new@mirro.app', password: 'WrongPassword!' });
    assert.equal(badLogin.status, 401);

    // Login valid password -> 200
    const goodLogin = await loginUser({ email: 'new@mirro.app', password: 'CorrectPass123!' });
    assert.equal(goodLogin.status, 200);
    assert.ok(goodLogin.body.token);

    // Logout deletes session -> 200
    let deletedSession = false;
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('DELETE FROM sessions')) deletedSession = true;
      return [{ affectedRows: 1 }];
    });
    const out = await logoutUser({ headers: { authorization: `Bearer ${goodLogin.body.token}` }, user: { id: 'u_1' } });
    assert.equal(out.status, 200);
    assert.equal(deletedSession, true);

    reportCase('TC_SVC_002', 'auth.service', 'Signup 400/409/201, Login 401/200 & Logout session revoke', 'allBranchesPassed=true');
  });

  test('TC_SVC_003 | workspace.service enforces non-empty names, owner-only rename/delete & keeps last workspace', async () => {
    const emptyWs = await createWorkspace('u_1', '   ');
    assert.equal(emptyWs.status, 400);

    const newWs = await createWorkspace('u_1', 'Design Team');
    assert.equal(newWs.status, 201);
    assert.equal(newWs.body.workspace.name, 'Design Team');

    // Rename: 404 missing, 403 non-owner, 200 owner
    mockPoolController.onQuery(async () => [[]]);
    assert.equal((await renameWorkspace('u_1', 'ws_missing', 'Renamed')).status, 404);

    mockPoolController.onQuery(async () => [[{ id: 'ws_shared', name: 'Shared', role: 'editor' }]]);
    assert.equal((await renameWorkspace('u_1', 'ws_shared', 'Renamed')).status, 403);

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('SELECT')) return [[{ id: 'ws_own', name: 'Old', role: 'owner' }]];
      return [{ affectedRows: 1 }];
    });
    const renamed = await renameWorkspace('u_1', 'ws_own', 'New Name');
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.workspace.name, 'New Name');

    // Delete: 400 cannot delete last owned workspace
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM workspaces')) return [[{ id: 'ws_only', name: 'Personal', role: 'owner' }]];
      return [{ affectedRows: 1 }];
    });
    assert.equal((await deleteWorkspace('u_1', 'ws_only')).status, 400);

    // Delete: 200 succeeds when another owned workspace exists
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM workspaces')) {
        return [[
          { id: 'ws_a', name: 'Personal', role: 'owner' },
          { id: 'ws_b', name: 'Old Team', role: 'owner' },
        ]];
      }
      return [{ affectedRows: 1 }];
    });
    const delRes = await deleteWorkspace('u_1', 'ws_b');
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.fallbackWorkspaceId, 'ws_a');

    reportCase('TC_SVC_003', 'workspace.service', 'Create, owner-only rename, protect last workspace & delete fallback', 'allBranchesPassed=true');
  });

  test('TC_SVC_004 | board.service enforces workspace access, template lookup, rename/move, bgColor hex & delete', async () => {
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM workspaces')) return [[{ id: 'ws_home', name: 'Home', role: 'owner' }]];
      if (sql.includes('FROM templates')) return [[]];
      if (sql.includes('FROM boards')) return [[]];
      return [{ affectedRows: 1 }];
    });

    // Foreign workspace -> 403
    assert.equal((await createBoard('u_1', { workspaceId: 'ws_other' })).status, 403);
    // Missing template -> 404
    assert.equal((await createBoard('u_1', { templateId: 'tpl_missing' })).status, 404);

    // Valid template-seeded board -> 201
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM workspaces')) return [[{ id: 'ws_home', name: 'Home', role: 'owner' }]];
      if (sql.includes('FROM templates')) {
        return [[{
          id: 'tpl_retro',
          name: 'Retro',
          objects_json: JSON.stringify([{ type: 'sticky', x: 40, y: 50, text: 'Went well' }]),
        }]];
      }
      return [{ affectedRows: 1 }];
    });
    const created = await createBoard('u_1', { templateId: 'tpl_retro', name: 'Sprint 1' });
    assert.equal(created.status, 201);
    assert.equal(created.body.board.objectCount, 1);

    // updateBoard: 404 missing, 400 empty patch, 403 foreign target workspace, 200 rename+move
    mockPoolController.onQuery(async () => [[]]);
    assert.equal((await updateBoard('u_1', 'b_missing', { name: 'X' })).status, 404);

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ id: 'b_1', name: 'Old', workspaceId: 'ws_home', workspaceName: 'Home' }]];
      return [[]];
    });
    assert.equal((await updateBoard('u_1', 'b_1', {})).status, 400);
    assert.equal((await updateBoard('u_1', 'b_1', { workspaceId: 'ws_forbidden' })).status, 403);

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM boards')) return [[{ id: 'b_1', name: 'Old', workspaceId: 'ws_home', workspaceName: 'Home' }]];
      if (sql.includes('SELECT w.name, wm.role')) return [[{ id: 'ws_new', name: 'Team', role: 'owner' }]];
      return [{ affectedRows: 1 }];
    });
    const moved = await updateBoard('u_1', 'b_1', { name: 'Renamed', workspaceId: 'ws_new' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.board.name, 'Renamed');
    assert.equal(moved.body.board.workspaceId, 'ws_new');

    // Background color hex validation + delete
    assert.equal((await updateBoardBackground('u_1', 'b_1', 'red;alert(1)')).status, 400);
    assert.equal((await updateBoardBackground('u_1', 'b_1', '#0f172a')).status, 200);
    assert.equal((await deleteBoard('u_1', 'b_1')).status, 200);

    reportCase('TC_SVC_004', 'board.service', 'Workspace/template guards, updateBoard, bgColor XSS guard & delete', 'allBranchesPassed=true');
  });

  test('TC_SVC_005 | object.service validates create/update/delete/batch and zeroes connector rotation', async () => {
    assert.equal((await createBoardObject('b_1', 'u_1', { type: 'invalid_shape' })).status, 400);

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('MAX(z_index)')) return [[{ maxZ: 4 }]];
      return [{ affectedRows: 1 }];
    });
    const created = await createBoardObject('b_1', 'u_1', {
      type: 'connector',
      x: 100,
      y: 120,
      w: 200,
      h: -40,
      rotation: 45,
      text: 'Arrow',
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.object.rotation, 0);
    assert.equal(created.body.object.zIndex, 5);

    // updateBoardObject: 404 missing, 400 empty patch, 200 valid update
    mockPoolController.onQuery(async () => [[]]);
    assert.equal((await updateBoardObject('b_1', 'obj_missing', 'u_1', { text: 'Hi' })).status, 404);

    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('FROM board_objects')) {
        return [[{ id: 'obj_1', boardId: 'b_1', type: 'sticky', x: 10, y: 20, w: 200, h: 150, text: 'Old', color: '#FEF08A', rotation: 0, zIndex: 1 }]];
      }
      return [{ affectedRows: 1 }];
    });
    assert.equal((await updateBoardObject('b_1', 'obj_1', 'u_1', {})).status, 400);
    const patched = await updateBoardObject('b_1', 'obj_1', 'u_1', { text: 'Updated', color: '#BFDBFE' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.object.text, 'Updated');

    // deleteBoardObject: 404 missing, 200 deleted
    mockPoolController.onQuery(async () => [[]]);
    assert.equal((await deleteBoardObject('b_1', 'obj_missing', 'u_1')).status, 404);
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('SELECT type, text')) return [[{ type: 'sticky', text: 'Bye' }]];
      return [{ affectedRows: 1 }];
    });
    assert.equal((await deleteBoardObject('b_1', 'obj_1', 'u_1')).status, 200);

    // batchMutateBoardObjects: 400 bad payload, 200 transactional commit
    assert.equal((await batchMutateBoardObjects('b_1', 'u_1', { updates: 'not-array' })).status, 400);
    mockPoolController.onQuery(async (sql) => {
      if (sql.includes('SELECT type, w, h')) return [[{ type: 'sticky', w: 200, h: 150 }]];
      if (sql.startsWith('UPDATE board_objects') || sql.startsWith('DELETE FROM board_objects')) return [{ affectedRows: 1 }];
      if (sql.includes('FROM board_objects')) return [[{ id: 'obj_1', type: 'sticky', x: 30, y: 40, w: 200, h: 150, text: 'Batch', color: '#FEF08A', rotation: 0, zIndex: 1 }]];
      return [{ affectedRows: 1 }];
    });
    const batchRes = await batchMutateBoardObjects('b_1', 'u_1', {
      updates: [{ id: 'obj_1', x: 30, y: 40, text: 'Batch' }],
      deleteIds: ['obj_del'],
    });
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.body.updated, 1);
    assert.equal(batchRes.body.deleted, 1);

    reportCase('TC_SVC_005', 'object.service', 'Create, connector rotation=0, patch, delete & batch transaction', 'allBranchesPassed=true');
  });

  test('TC_SVC_006 | eval.service blocks requests when ENABLE_EVAL_HOOKS is off and provisions 4 role tokens when enabled', async () => {
    const prev = process.env.ENABLE_EVAL_HOOKS;
    try {
      delete process.env.ENABLE_EVAL_HOOKS;
      const blocked = await createEvalSession();
      assert.equal(blocked.status, 403);

      process.env.ENABLE_EVAL_HOOKS = 'true';
      mockPoolController.onQuery(async () => [{ affectedRows: 1 }]);
      const provisioned = await createEvalSession();
      assert.equal(provisioned.status, 201);
      assert.ok(provisioned.body.board_id);
      assert.ok(provisioned.body.owner_token);
      assert.ok(provisioned.body.editor_token);
      assert.ok(provisioned.body.commenter_token);
      assert.ok(provisioned.body.viewer_token);
      reportCase('TC_SVC_006', 'eval.service', 'Env-flag gate 403 & 4-role eval session provisioning 201', `board=${provisioned.body.board_id}`);
    } finally {
      if (prev === undefined) delete process.env.ENABLE_EVAL_HOOKS;
      else process.env.ENABLE_EVAL_HOOKS = prev;
    }
  });
});
