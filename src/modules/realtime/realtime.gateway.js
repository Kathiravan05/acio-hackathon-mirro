/**
 * Real-time WebSocket gateway attached to Mirro's Node HTTP server.
 * Enforces SHA-256 session authentication + board RBAC on upgrade, tracks active board rooms,
 * relays Yjs CRDT state/updates with server-side write checks, and maintains socket heartbeats.
 * @module modules/realtime/realtime.gateway
 */
import { WebSocketServer, WebSocket } from 'ws';
import { hasBoardRole, makeId } from '../../utils/crypto.js';
import { getRedisConfig } from '../../config/env.js';
import { authenticateBoardSocket, authenticateUserSocket, parseBoardSocketPath } from './realtime.auth.js';
import { defaultRoomManager } from './realtime.rooms.js';
import { createPresenceTracker } from './realtime.presence.js';
import { createRedisPubSub } from './realtime.pubsub.js';

const HTTP_STATUS_TEXT = {
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

function rejectUpgrade(socket, status, errorMessage) {
  if (!socket || socket.destroyed) return;
  const payload = JSON.stringify({ error: errorMessage });
  const reason = HTTP_STATUS_TEXT[status] || 'Error';
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\n`
    + 'Connection: close\r\n'
    + 'Content-Type: application/json; charset=utf-8\r\n'
    + `Content-Length: ${Buffer.byteLength(payload)}\r\n`
    + '\r\n'
    + payload,
  );
  socket.destroy();
}

function sendJson(ws, message) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

/**
 * Attaches the `/ws/boards/:boardId` WebSocket gateway onto an existing `http.Server`.
 *
 * @param {import('http').Server} httpServer
 * @param {object} [options]
 * @param {number} [options.pingIntervalMs=30000]
 * @param {number} [options.maxPayload=262144]
 * @param {number} [options.maxClientsPerBoard=64]
 * @param {ReturnType<import('./realtime.rooms.js').createRoomManager>} [options.roomManager]
 */
export function attachRealtimeGateway(
  httpServer,
  {
    pingIntervalMs = 30000,
    maxPayload = 256 * 1024,
    maxClientsPerBoard = 64,
    roomManager = defaultRoomManager,
    presenceTracker = createPresenceTracker(),
    redisUrl = getRedisConfig().redisUrl,
    redisChannelPrefix = getRedisConfig().channelPrefix,
  } = {},
) {
  const wss = new WebSocketServer({ noServer: true, maxPayload });
  /** @type {Map<string, Set<import('ws').WebSocket>>} */
  const boardSockets = new Map();
  /** @type {Map<string, Set<import('ws').WebSocket>>} */
  const userSockets = new Map();
  /** @type {Map<string, Set<import('ws').WebSocket>>} */
  const userBoardSockets = new Map();

  function addSocket(boardId, ws) {
    let set = boardSockets.get(boardId);
    if (!set) {
      set = new Set();
      boardSockets.set(boardId, set);
    }
    set.add(ws);
    const userId = ws.clientMeta?.userId;
    if (userId) {
      let uSet = userBoardSockets.get(userId);
      if (!uSet) {
        uSet = new Set();
        userBoardSockets.set(userId, uSet);
      }
      uSet.add(ws);
    }
  }

  function addUserSocket(userId, ws) {
    let set = userSockets.get(userId);
    if (!set) {
      set = new Set();
      userSockets.set(userId, set);
    }
    set.add(ws);
  }

  function removeUserSocket(ws) {
    const meta = ws.clientMeta;
    if (!meta?.userId) return;
    const set = userSockets.get(meta.userId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) userSockets.delete(meta.userId);
    }
  }

  function removeSocket(ws) {
    const meta = ws.clientMeta;
    if (!meta) return;
    if (meta.scope === 'notifications') {
      removeUserSocket(ws);
      return;
    }
    const set = boardSockets.get(meta.boardId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) boardSockets.delete(meta.boardId);
    }
    if (meta.userId) {
      const uSet = userBoardSockets.get(meta.userId);
      if (uSet) {
        uSet.delete(ws);
        if (uSet.size === 0) userBoardSockets.delete(meta.userId);
      }
    }
    roomManager.releaseRoomSocket(meta.boardId, ws);
    const leftEntry = presenceTracker.leave(meta.boardId, meta.connectionId);
    if (leftEntry) {
      broadcastToBoard(
        meta.boardId,
        {
          type: 'presence:leave',
          connectionId: meta.connectionId,
          userId: meta.userId,
        },
        { excludeWs: ws },
      );
    }
  }

  function localBroadcastToBoard(boardId, message, { excludeWs = null } = {}) {
    const set = boardSockets.get(boardId);
    if (!set || set.size === 0) return 0;
    const encoded = typeof message === 'string' || Buffer.isBuffer(message) || message instanceof Uint8Array
      ? message
      : JSON.stringify(message);
    let sent = 0;
    for (const client of set) {
      if (client === excludeWs || client.readyState !== WebSocket.OPEN) continue;
      client.send(encoded);
      sent += 1;
    }
    return sent;
  }

  function localHandleAccessChange(boardId, userId, nextRole) {
    const set = boardSockets.get(boardId);
    if (!set || set.size === 0 || !userId) return 0;
    const targets = [...set].filter((client) => client.clientMeta?.userId === userId);
    if (targets.length === 0) return 0;

    if (!nextRole) {
      for (const client of targets) {
        sendJson(client, {
          type: 'access:revoked',
          boardId,
          reason: 'Your access to this board was removed.',
        });
        removeSocket(client);
        try {
          client.close(4003, 'Access revoked');
        } catch {
          client.terminate();
        }
      }
      return targets.length;
    }

    const canEdit = hasBoardRole(nextRole, 'editor');
    for (const client of targets) {
      client.clientMeta.role = nextRole;
      sendJson(client, {
        type: 'access:updated',
        boardId,
        role: nextRole,
        canEdit,
      });
    }
    presenceTracker.updateRole(boardId, userId, nextRole);
    localBroadcastToBoard(boardId, {
      type: 'presence:role',
      userId,
      role: nextRole,
    });
    return targets.length;
  }

  function localNotifyUser(userId, message) {
    if (!userId || !message) return 0;
    const encoded = typeof message === 'string' ? message : JSON.stringify(message);
    let sent = 0;
    const notifSet = userSockets.get(userId);
    const boardSet = userBoardSockets.get(userId);
    if (notifSet) {
      for (const client of notifSet) {
        if (client.readyState !== WebSocket.OPEN) continue;
        client.send(encoded);
        sent += 1;
      }
    }
    if (boardSet) {
      for (const client of boardSet) {
        if (client.readyState !== WebSocket.OPEN) continue;
        client.send(encoded);
        sent += 1;
      }
    }
    return sent;
  }

  const pubsub = createRedisPubSub({
    redisUrl,
    channelPrefix: redisChannelPrefix,
    onMessage: (env) => {
      const { kind, data } = env;
      if (kind === 'board:event' && data?.boardId && data?.message) {
        if (data.message.type === 'yjs:update' && data.message.update && typeof roomManager.applyRemotePubSubUpdate === 'function') {
          roomManager.applyRemotePubSubUpdate(data.boardId, data.message.update);
        }
        localBroadcastToBoard(data.boardId, data.message);
      } else if (kind === 'access:change' && data?.boardId && data?.userId) {
        localHandleAccessChange(data.boardId, data.userId, data.nextRole ?? null);
      } else if (kind === 'user:notify' && data?.userId && data?.message) {
        localNotifyUser(data.userId, data.message);
      }
    },
  });
  if (pubsub.isEnabled()) {
    pubsub.start().catch(() => null);
  }

  function broadcastToBoard(boardId, message, { excludeWs = null, publish = true } = {}) {
    const sent = localBroadcastToBoard(boardId, message, { excludeWs });
    if (publish && pubsub.isConnected() && message && typeof message === 'object') {
      pubsub.publish('board:event', { boardId, message });
    }
    return sent;
  }

  function handleAccessChange(boardId, userId, nextRole) {
    const count = localHandleAccessChange(boardId, userId, nextRole);
    if (pubsub.isConnected()) {
      pubsub.publish('access:change', { boardId, userId, nextRole: nextRole ?? null });
    }
    return count;
  }

  function notifyUser(userId, message) {
    const count = localNotifyUser(userId, message);
    if (pubsub.isConnected()) {
      pubsub.publish('user:notify', { userId, message });
    }
    return count;
  }

  roomManager.setBroadcastHandler(broadcastToBoard);
  roomManager.setAccessChangeHandler(handleAccessChange);
  if (typeof roomManager.setUserNotifyHandler === 'function') {
    roomManager.setUserNotifyHandler(notifyUser);
  }

  wss.on('connection', (ws) => {
    const meta = ws.clientMeta;

    if (meta.scope === 'notifications') {
      addUserSocket(meta.userId, ws);
      sendJson(ws, {
        type: 'ws:connected',
        connectionId: meta.connectionId,
        scope: 'notifications',
        user: {
          id: meta.userId,
          name: meta.userName,
          color: meta.userColor,
        },
        serverTime: Date.now(),
      });

      ws.on('pong', () => {
        if (ws.clientMeta) ws.clientMeta.isAlive = true;
      });

      ws.on('message', (rawData, isBinary) => {
        if (isBinary) {
          sendJson(ws, { type: 'ws:error', error: 'Binary frames are not supported on this endpoint' });
          return;
        }
        let msg;
        try {
          msg = JSON.parse(String(rawData || ''));
        } catch {
          sendJson(ws, { type: 'ws:error', error: 'Invalid JSON message' });
          return;
        }
        if (msg?.type === 'ping') {
          sendJson(ws, { type: 'pong', ts: Date.now() });
          return;
        }
        sendJson(ws, { type: 'ws:error', error: 'Unsupported message type on notifications socket' });
      });

      ws.on('close', () => {
        removeSocket(ws);
      });

      ws.on('error', () => {
        removeSocket(ws);
      });
      return;
    }

    addSocket(meta.boardId, ws);
    roomManager.addSocketToRoom(meta.boardId, ws).catch((err) => {
      console.error('Room join error:', err.message);
    });

    sendJson(ws, {
      type: 'ws:connected',
      connectionId: meta.connectionId,
      boardId: meta.boardId,
      role: meta.role,
      canEdit: hasBoardRole(meta.role, 'editor'),
      user: {
        id: meta.userId,
        name: meta.userName,
        color: meta.userColor,
      },
      serverTime: Date.now(),
    });

    const syncState = roomManager.getEncodedSyncState(meta.boardId);
    if (syncState) {
      sendJson(ws, {
        type: 'yjs:sync',
        boardId: meta.boardId,
        role: meta.role,
        state: syncState,
      });
    }

    const presenceEntry = presenceTracker.join(meta.boardId, meta);
    sendJson(ws, {
      type: 'presence:state',
      boardId: meta.boardId,
      selfConnectionId: meta.connectionId,
      users: presenceTracker.listBoardPresence(meta.boardId),
    });
    if (presenceEntry) {
      broadcastToBoard(
        meta.boardId,
        {
          type: 'presence:join',
          user: presenceEntry,
        },
        { excludeWs: ws },
      );
    }

    ws.on('pong', () => {
      if (ws.clientMeta) ws.clientMeta.isAlive = true;
    });

    ws.on('message', async (rawData, isBinary) => {
      if (isBinary) {
        sendJson(ws, { type: 'ws:error', error: 'Binary frames are not supported on this endpoint yet' });
        return;
      }
      let msg;
      try {
        msg = JSON.parse(String(rawData || ''));
      } catch {
        sendJson(ws, { type: 'ws:error', error: 'Invalid JSON message' });
        return;
      }
      if (!msg || typeof msg.type !== 'string') {
        sendJson(ws, { type: 'ws:error', error: 'Message type is required' });
        return;
      }

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong', ts: Date.now() });
        return;
      }

      if (msg.type === 'yjs:sync-request') {
        await roomManager.acquireRoom(meta.boardId);
        const state = roomManager.getEncodedSyncState(meta.boardId);
        sendJson(ws, { type: 'yjs:sync', boardId: meta.boardId, role: meta.role, state });
        return;
      }

      if (msg.type === 'presence:cursor') {
        const updated = presenceTracker.updateCursor(
          meta.boardId,
          meta.connectionId,
          msg.cursor,
          msg.tool,
        );
        if (updated) {
          broadcastToBoard(
            meta.boardId,
            {
              type: 'presence:cursor',
              connectionId: updated.connectionId,
              userId: updated.userId,
              cursor: updated.cursor,
              tool: updated.tool,
              updatedAt: updated.lastActive,
            },
            { excludeWs: ws },
          );
        }
        return;
      }

      if (msg.type === 'presence:selection') {
        const canModify = hasBoardRole(meta.role, 'editor');
        const updated = presenceTracker.updateSelection(
          meta.boardId,
          meta.connectionId,
          canModify ? msg.selectedIds : [],
          canModify ? msg.editingId : null,
        );
        if (updated) {
          broadcastToBoard(
            meta.boardId,
            {
              type: 'presence:selection',
              connectionId: updated.connectionId,
              userId: updated.userId,
              selectedIds: updated.selectedIds,
              editingId: updated.editingId,
              updatedAt: updated.lastActive,
            },
            { excludeWs: ws },
          );
        }
        return;
      }

      if (msg.type === 'presence:transform') {
        const canModify = hasBoardRole(meta.role, 'editor');
        const updated = presenceTracker.updateTransform(
          meta.boardId,
          meta.connectionId,
          canModify ? msg.patches : [],
        );
        if (updated) {
          broadcastToBoard(
            meta.boardId,
            {
              type: 'presence:transform',
              connectionId: updated.connectionId,
              userId: updated.userId,
              patches: updated.transforms,
              updatedAt: updated.lastActive,
            },
            { excludeWs: ws },
          );
        }
        return;
      }

      if (msg.type === 'yjs:update') {
        try {
          const result = await roomManager.applyClientUpdate(meta.boardId, msg.update, meta);
          if (!result.ok) {
            sendJson(ws, { type: 'ws:error', code: result.code, error: result.error });
            return;
          }
          if (msg.clientSeq !== undefined && msg.clientSeq !== null) {
            sendJson(ws, { type: 'yjs:ack', clientSeq: msg.clientSeq });
          }
          broadcastToBoard(
            meta.boardId,
            {
              type: 'yjs:update',
              update: result.broadcastUpdate,
              originUserId: meta.userId,
              originConnectionId: meta.connectionId,
            },
            { excludeWs: result.revertedName ? null : ws },
          );
          if (result.revertedName) {
            sendJson(ws, {
              type: 'ws:error',
              code: 'FORBIDDEN',
              error: 'Only the board owner can rename this board',
            });
          }
        } catch (err) {
          console.error('CRDT update failed:', err);
          sendJson(ws, { type: 'ws:error', code: 'SYNC_ERROR', error: 'Failed to process board update' });
        }
      }
    });

    ws.on('close', () => {
      removeSocket(ws);
    });

    ws.on('error', () => {
      removeSocket(ws);
    });
  });

  async function onUpgrade(req, socket, head) {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      rejectUpgrade(socket, 404, 'Invalid WebSocket path');
      return;
    }

    if (!parsedUrl.pathname.startsWith('/ws')) {
      rejectUpgrade(socket, 404, 'WebSocket endpoint not found');
      return;
    }

    if (parsedUrl.pathname === '/ws/notifications') {
      let auth;
      try {
        auth = await authenticateUserSocket(req, parsedUrl);
      } catch (err) {
        console.error('Notifications WebSocket auth error:', err);
        rejectUpgrade(socket, 500, 'WebSocket authentication failed');
        return;
      }

      if (!auth.ok) {
        rejectUpgrade(socket, auth.status, auth.error);
        return;
      }

      if (socket.destroyed) return;

      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.clientMeta = {
          connectionId: makeId('wsn'),
          scope: 'notifications',
          userId: auth.user.id,
          userName: auth.user.name,
          userColor: auth.user.color,
          isAlive: true,
        };
        wss.emit('connection', ws, req);
      });
      return;
    }

    const boardId = parseBoardSocketPath(parsedUrl.pathname);
    if (!boardId) {
      rejectUpgrade(socket, 404, 'WebSocket endpoint not found');
      return;
    }

    let auth;
    try {
      auth = await authenticateBoardSocket(req, parsedUrl, boardId);
    } catch (err) {
      console.error('WebSocket auth error:', err);
      rejectUpgrade(socket, 500, 'WebSocket authentication failed');
      return;
    }

    if (!auth.ok) {
      rejectUpgrade(socket, auth.status, auth.error);
      return;
    }

    if (socket.destroyed) return;

    const existingSet = boardSockets.get(boardId);
    if (existingSet && existingSet.size >= maxClientsPerBoard) {
      rejectUpgrade(socket, 503, 'Board collaboration room is at capacity');
      return;
    }

    try {
      await roomManager.acquireRoom(boardId);
    } catch (err) {
      console.error('Room initialization error:', err);
      rejectUpgrade(socket, 500, 'Could not initialize collaboration room');
      return;
    }

    if (socket.destroyed) return;

    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.clientMeta = {
        connectionId: makeId('ws'),
        boardId: auth.boardId,
        userId: auth.user.id,
        userName: auth.user.name,
        userColor: auth.user.color,
        role: auth.role,
        isAlive: true,
      };
      wss.emit('connection', ws, req);
    });
  }

  httpServer.on('upgrade', onUpgrade);

  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.clientMeta?.isAlive) {
        removeSocket(ws);
        ws.terminate();
        continue;
      }
      ws.clientMeta.isAlive = false;
      ws.ping();
    }
  }, pingIntervalMs);
  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  function getRoomStats() {
    const stats = {};
    for (const [bId, set] of boardSockets.entries()) {
      stats[bId] = set.size;
    }
    let notificationConnections = 0;
    for (const set of userSockets.values()) {
      notificationConnections += set.size;
    }
    return {
      roomCount: boardSockets.size,
      totalConnections: wss.clients.size,
      notificationConnections,
      boards: stats,
      crdt: roomManager.getRoomStats(),
      presence: presenceTracker.getStats(),
      pubsub: pubsub.getStats(),
    };
  }

  function getBoardSockets(boardId) {
    return [...(boardSockets.get(boardId) || [])];
  }

  async function close() {
    clearInterval(heartbeatTimer);
    httpServer.off('upgrade', onUpgrade);
    for (const client of wss.clients) {
      client.terminate();
    }
    boardSockets.clear();
    userSockets.clear();
    userBoardSockets.clear();
    presenceTracker.clear();
    await pubsub.close().catch(() => null);
    await roomManager.shutdown();
    return new Promise((resolve) => {
      wss.close(() => resolve());
    });
  }

  return { wss, roomManager, pubsub, getRoomStats, getBoardSockets, broadcastToBoard, notifyUser, close };
}
