// Unit & HTTP-upgrade handshake tests for src/modules/realtime/realtime.auth.js & realtime.gateway.js.
// Run via: npm test  or  npm run test:qa
import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import { WebSocket } from 'ws';
import { hashToken } from '../../src/utils/crypto.js';
import { mockPoolController, registerMockDbHook, reportCase } from '../setup/test-setup.js';

registerMockDbHook();
const { parseBoardSocketPath, extractSocketToken, authenticateBoardSocket } = await import('../../src/modules/realtime/realtime.auth.js');
const { attachRealtimeGateway } = await import('../../src/modules/realtime/realtime.gateway.js');

beforeEach(() => {
  mockPoolController.reset();
});

async function startTestServer(gatewayOpts = {}) {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const gateway = attachRealtimeGateway(server, { pingIntervalMs: 60000, ...gatewayOpts });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseWsUrl: `ws://127.0.0.1:${port}`,
    gateway,
    async stop() {
      await gateway.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function connectWsExpectUpgradeReject(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    ws.on('unexpected-response', (_req, res) => {
      if (settled) return;
      settled = true;
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        ws.terminate();
        resolve({ statusCode: res.statusCode, body });
      });
    });
    ws.on('open', () => {
      if (settled) return;
      settled = true;
      ws.close();
      reject(new Error('Expected upgrade rejection, but socket connected'));
    });
    ws.on('error', () => {
      // Ignored after unexpected-response
    });
  });
}

function connectWsAndReadWelcome(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out waiting for ws:connected'));
    }, 3000);
    ws.on('message', (data) => {
      clearTimeout(timer);
      try {
        resolve({ ws, welcome: JSON.parse(String(data)) });
      } catch (err) {
        ws.terminate();
        reject(err);
      }
    });
    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(timer);
      ws.terminate();
      reject(new Error(`Unexpected HTTP status ${res.statusCode}`));
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

describe('Real-Time WebSocket Gateway & Auth Handshake Checks', () => {
  test('TC_WS_001 | WebSocket path parser and token extractor accept valid routes/tokens and reject malformed paths', () => {
    const validId = parseBoardSocketPath('/ws/boards/b_a1b2c3d4e5f6');
    const badPath = parseBoardSocketPath('/ws/other/b_1');
    const traversalPath = parseBoardSocketPath('/ws/boards/..%2Fetc');

    const headerTok = extractSocketToken(
      { headers: { authorization: 'Bearer tok_header_123' } },
      new URL('ws://localhost/ws/boards/b_1?token=tok_query_456'),
    );
    const queryTok = extractSocketToken(
      { headers: {} },
      new URL('ws://localhost/ws/boards/b_1?token=tok_query_456'),
    );
    const missingTok = extractSocketToken(
      { headers: {} },
      new URL('ws://localhost/ws/boards/b_1'),
    );

    assert.equal(validId, 'b_a1b2c3d4e5f6');
    assert.equal(badPath, null);
    assert.equal(traversalPath, null);
    assert.equal(headerTok, 'tok_header_123');
    assert.equal(queryTok, 'tok_query_456');
    assert.equal(missingTok, null);
    reportCase('TC_WS_001', 'realtime.auth', 'Path validation and Bearer/query token extraction', `board=${validId}, header=${headerTok}, query=${queryTok}`);
  });

  test('TC_WS_002 | WebSocket upgrade rejects missing, unknown, or expired login tokens with HTTP 401', async () => {
    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) {
        return [[{ id: 'u_1', name: 'Ava', email: 'ava@mirro.app', color: '#2563EB', expires_at: Date.now() - 5000 }]];
      }
      return [[]];
    });

    const srv = await startTestServer();
    try {
      const noToken = await connectWsExpectUpgradeReject(`${srv.baseWsUrl}/ws/boards/b_room_1`);
      const expired = await connectWsExpectUpgradeReject(`${srv.baseWsUrl}/ws/boards/b_room_1?token=expired_tok`);

      assert.equal(noToken.statusCode, 401);
      assert.equal(expired.statusCode, 401);
      assert.equal(srv.gateway.getRoomStats().totalConnections, 0);
      reportCase('TC_WS_002', 'realtime.gateway', 'Reject missing/expired WS token with 401', `noToken=${noToken.statusCode}, expired=${expired.statusCode}`);
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_003 | WebSocket upgrade rejects signed-in users who are not members of the board with HTTP 403', async () => {
    const rawToken = 'valid_outsider_tok';
    const expectedHash = hashToken(rawToken);
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        assert.equal(params[0], expectedHash);
        return [[{ id: 'u_out', name: 'Outsider', email: 'out@mirro.app', color: '#64748B', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) {
        return [[]];
      }
      return [[]];
    });

    const srv = await startTestServer();
    try {
      const res = await connectWsExpectUpgradeReject(`${srv.baseWsUrl}/ws/boards/b_private_1?token=${rawToken}`);
      assert.equal(res.statusCode, 403);
      assert.match(res.body, /No access to this board/);
      reportCase('TC_WS_003', 'realtime.gateway', 'Reject non-member WS upgrade with 403', `status=${res.statusCode}`);
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_004 | WebSocket upgrade rejects unknown WebSocket routes cleanly with HTTP 404', async () => {
    const srv = await startTestServer();
    try {
      const res = await connectWsExpectUpgradeReject(`${srv.baseWsUrl}/ws/unknown/path`);
      assert.equal(res.statusCode, 404);
      reportCase('TC_WS_004', 'realtime.gateway', 'Reject non-board WS path with 404', `status=${res.statusCode}`);
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_005 | Authorized collaborators connect with server-verified role and clean up empty rooms on leave', async () => {
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_editor')) {
          return [[{ id: 'u_ed', name: 'Eli', email: 'eli@mirro.app', color: '#16A34A', expires_at: Date.now() + 60000 }]];
        }
        if (params[0] === hashToken('tok_viewer')) {
          return [[{ id: 'u_vw', name: 'Vic', email: 'vic@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
        }
      }
      if (sql.includes('FROM board_members')) {
        if (params[1] === 'u_ed') return [[{ role: 'editor' }]];
        if (params[1] === 'u_vw') return [[{ role: 'viewer' }]];
      }
      return [[]];
    });

    const srv = await startTestServer();
    try {
      const edConn = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_collab_1`, {
        Authorization: 'Bearer tok_editor',
      });
      const vwConn = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_collab_1?token=tok_viewer`);

      assert.equal(edConn.welcome.type, 'ws:connected');
      assert.equal(edConn.welcome.role, 'editor');
      assert.equal(edConn.welcome.canEdit, true);
      assert.equal(vwConn.welcome.role, 'viewer');
      assert.equal(vwConn.welcome.canEdit, false);
      assert.equal(srv.gateway.getRoomStats().boards.b_collab_1, 2);

      const edClosed = new Promise((r) => edConn.ws.once('close', r));
      const vwClosed = new Promise((r) => vwConn.ws.once('close', r));
      edConn.ws.close();
      vwConn.ws.close();
      await Promise.all([edClosed, vwClosed]);
      await new Promise((r) => setTimeout(r, 25));

      assert.equal(srv.gateway.getRoomStats().roomCount, 0);
      assert.equal(srv.gateway.getRoomStats().totalConnections, 0);
      reportCase('TC_WS_005', 'realtime.gateway', 'Editor + viewer WS handshake & automatic room eviction on close', 'roomsAfterClose=0');
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_006 | WebSocket gateway answers ping keepalives and returns ws:error on malformed frames without crashing', async () => {
    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) {
        return [[{ id: 'u_1', name: 'Ava', email: 'ava@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) {
        return [[{ role: 'owner' }]];
      }
      return [[]];
    });

    const srv = await startTestServer();
    try {
      const { ws } = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_ping_1?token=tok_owner`);
      const replies = [];
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data));
        if (msg.type === 'pong' || msg.type === 'ws:error') replies.push(msg);
      });

      ws.send(JSON.stringify({ type: 'ping' }));
      ws.send('not-valid-json');
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(replies[0]?.type, 'pong');
      assert.equal(replies[1]?.type, 'ws:error');
      ws.close();
      reportCase('TC_WS_006', 'realtime.gateway', 'Ping keepalive & malformed frame error handling', JSON.stringify(replies.map((r) => r.type)));
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_007 | realtime.auth handles malformed URI encoding, missing tokens/req, and invalid DB role strings', async () => {
    assert.equal(parseBoardSocketPath('/ws/boards/%E0%A4%A'), null);
    assert.equal(parseBoardSocketPath(''), null);
    assert.equal(extractSocketToken(null, null), null);
    assert.equal(extractSocketToken({ headers: {} }, new URL('ws://localhost/ws/boards/b_1?token=   ')), null);

    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) return [[]];
      return [[]];
    });
    const noSess = await authenticateBoardSocket(
      { headers: { authorization: 'Bearer unknown_tok' } },
      new URL('ws://localhost/ws/boards/b_1'),
      'b_1',
    );
    assert.equal(noSess.ok, false);
    assert.equal(noSess.status, 401);

    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) {
        return [[{ id: 'u_badrole', name: 'Bad', email: 'b@m.app', color: '#000', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'not-a-role' }]];
      return [[]];
    });
    const badRole = await authenticateBoardSocket(
      { headers: {} },
      new URL('ws://localhost/ws/boards/b_1?token=valid_tok'),
      'b_1',
    );
    assert.equal(badRole.ok, false);
    assert.equal(badRole.status, 403);
    reportCase('TC_WS_007', 'realtime.auth', 'Malformed URI decode, unknown session & invalid role branch guards', 'malformedUri=null, unknownSess=401, badRole=403');
  });

  test('TC_WS_008 | WebSocket gateway rejects connections past maxClientsPerBoard with HTTP 503', async () => {
    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) {
        return [[{ id: 'u_cap', name: 'Cap', email: 'cap@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'editor' }]];
      return [[]];
    });

    const srv = await startTestServer({ maxClientsPerBoard: 2 });
    try {
      const c1 = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_cap_1?token=tok_c1`);
      const c2 = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_cap_1?token=tok_c2`);
      const rejected = await connectWsExpectUpgradeReject(`${srv.baseWsUrl}/ws/boards/b_cap_1?token=tok_c3`);

      assert.equal(rejected.statusCode, 503);
      assert.match(rejected.body, /at capacity/i);
      c1.ws.close();
      c2.ws.close();
      reportCase('TC_WS_008', 'realtime.gateway', 'Enforce maxClientsPerBoard with HTTP 503', `thirdClient=${rejected.statusCode}`);
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_009 | WebSocket gateway rejects binary/type-less frames with ws:error and answers yjs:sync-request', async () => {
    mockPoolController.onExecute(async (sql) => {
      if (sql.includes('FROM sessions')) {
        return [[{ id: 'u_sync', name: 'Sync', email: 's@mirro.app', color: '#16A34A', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'editor' }]];
      return [[]];
    });

    const srv = await startTestServer();
    try {
      const { ws } = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_frames_1?token=tok_s`);
      const messages = [];
      ws.on('message', (data) => {
        messages.push(JSON.parse(String(data)));
      });

      ws.send(Buffer.from([0x01, 0x02, 0x03]), { binary: true });
      ws.send(JSON.stringify({ hello: 'no-type' }));
      ws.send(JSON.stringify({ type: 'yjs:sync-request' }));
      await new Promise((r) => setTimeout(r, 50));

      const errors = messages.filter((m) => m.type === 'ws:error');
      const syncs = messages.filter((m) => m.type === 'yjs:sync');
      assert.ok(errors.some((e) => /Binary frames/i.test(e.error)));
      assert.ok(errors.some((e) => /Message type is required/i.test(e.error)));
      assert.ok(syncs.length >= 1 && typeof syncs[0].state === 'string');
      ws.close();
      reportCase('TC_WS_009', 'realtime.gateway', 'Binary frame error, missing type error & yjs:sync-request', `errors=${errors.length}, syncs=${syncs.length}`);
    } finally {
      await srv.stop();
    }
  });

  test('TC_WS_010 | Revoking board access closes ALL open tabs for that user with code 4003 without affecting peers', async () => {
    mockPoolController.onExecute(async (sql, params) => {
      if (sql.includes('FROM sessions')) {
        if (params[0] === hashToken('tok_target')) {
          return [[{ id: 'u_target', name: 'Target', email: 't@mirro.app', color: '#DC2626', expires_at: Date.now() + 60000 }]];
        }
        return [[{ id: 'u_keep', name: 'Keeper', email: 'k@mirro.app', color: '#2563EB', expires_at: Date.now() + 60000 }]];
      }
      if (sql.includes('FROM board_members')) return [[{ role: 'editor' }]];
      return [[]];
    });

    const srv = await startTestServer();
    try {
      const tab1 = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_revoke_all?token=tok_target`);
      const tab2 = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_revoke_all?token=tok_target`);
      const peer = await connectWsAndReadWelcome(`${srv.baseWsUrl}/ws/boards/b_revoke_all?token=tok_keep`);

      const closed1 = new Promise((r) => tab1.ws.once('close', (code) => r(code)));
      const closed2 = new Promise((r) => tab2.ws.once('close', (code) => r(code)));
      const count = srv.gateway.roomManager.notifyAccessChange('b_revoke_all', 'u_target', null);
      const [code1, code2] = await Promise.all([closed1, closed2]);

      assert.equal(count, 2);
      assert.equal(code1, 4003);
      assert.equal(code2, 4003);
      assert.equal(peer.ws.readyState, WebSocket.OPEN);
      peer.ws.close();
      reportCase('TC_WS_010', 'realtime.gateway', 'Multi-tab access revocation closes all target tabs (4003) & preserves peer', `revokedTabs=${count}, codes=${code1}/${code2}`);
    } finally {
      await srv.stop();
    }
  });
});

