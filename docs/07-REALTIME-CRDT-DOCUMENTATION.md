# 07 — Realtime CRDT Documentation

## 1. CRDT Fundamentals
A **CRDT (Conflict-free Replicated Data Type)** lets multiple browsers edit the same shared state independently—even while offline or concurrently—and mathematically guarantees every replica converges to the same state when updates are exchanged.

- **Why not plain last-write-wins REST?** Concurrent updates to different properties of the same object (for example, User A moves a sticky while User B edits its text) overwrite each other unless merged field by field.
- **Why Yjs in Mirro?** Yjs encodes binary updates compactly, supports nested `Y.Map` field-level merging, provides per-origin `Y.UndoManager`, and serializes full snapshots (`Y.encodeStateAsUpdate`) for fast MySQL cold loads.

## 2. Shared Yjs Document Structure
Both server (`src/modules/realtime/realtime.sync.js`) and browser (`public/js/board/realtime-sync.js`) share one exact schema inside each board's `Y.Doc`:

- **`Y.Map('objects')`:** Keys are object IDs (`obj_...`); values are nested `Y.Map` instances containing normalized object fields (`id`, `boardId`, `type`, `x`, `y`, `w`, `h`, `text`, `color`, `rotation`, `textColor`, `fontFamily`, `fontSize`, `isBold`, `isItalic`, `bgColor`, `flipX`, `flipY`, `textAlign`, `textVAlign`, `zIndex`).
- **`Y.Map('meta')`:** Stores board-level metadata (`name`, `bgColor`).

To keep payloads small at 2,000 objects, both client and server use **sparse field encoding** (`writeObjectToYMap`) omitting default falsy values where safe.

## 3. Server-Side Realtime Architecture
Key files:
- `src/modules/realtime/realtime.gateway.js` — WebSocket upgrade router (`/ws/boards/:boardId` and `/ws/notifications`), message validation, broadcast fan-out, Redis Pub/Sub bridge.
- `src/modules/realtime/realtime.auth.js` — single-query session + RBAC verification on WS upgrade.
- `src/modules/realtime/realtime.rooms.js` — lazy per-board `Y.Doc` rooms, single-flight MySQL flush loop, REST/AI mutation injection, idle room eviction, `MAX_UPDATE_BYTES = 200 KB`.
- `src/modules/realtime/realtime.sync.js` — DB seeding (`LEFT JOIN board_snapshots` + `board_updates`), field sanitization, Yjs-to-MySQL dirty flush.
- `src/modules/realtime/realtime.presence.js` — ephemeral in-memory user list, cursors, selections, and active drag/resize transforms.
- `src/modules/realtime/realtime.pubsub.js` — optional Redis Pub/Sub adapter (`REDIS_URL`).

```mermaid
flowchart LR
    B1[Browser 1 Yjs Doc]
    B2[Browser 2 Yjs Doc]
    WS[WebSocket Gateway]
    Room[Server Yjs Room]
    San[Sanitize and RBAC Check]
    DB[MySQL Snapshots and Updates]
    Redis[Redis PubSub Optional]

    B1 -->|yjs update base64| WS
    WS --> San
    San --> Room
    Room -->|yjs ack| B1
    Room -->|yjs update delta| B2
    Room -->|debounced flush| DB
    Room -->|relay delta| Redis
    Redis -->|apply remote update| WS
```

## 4. WebSocket Message Protocol
All frames are JSON text messages (`binary` frames are rejected with `ws:error`).

| Direction | Message `type` | Purpose |
|---|---|---|
| Server -> Client | `ws:connected` | Initial connection confirmation with user info & role |
| Server -> Client | `yjs:sync` | Full base64-encoded `Y.Doc` state on join or `yjs:sync-request` |
| Client -> Server | `yjs:update` | Base64 binary delta + `clientSeq` (requires `editor`+) |
| Server -> Client | `yjs:ack` | Confirms server accepted & applied `clientSeq` |
| Server -> Client | `yjs:update` | Broadcasts delta to other room clients & across Redis |
| Bidirectional | `ping` / `pong` | Keepalive heartbeat |
| Bidirectional | `presence:cursor` | Live cursor `{ x, y }` |
| Bidirectional | `presence:selection` | Selected object IDs |
| Bidirectional | `presence:transform` | In-progress drag/resize preview |
| Server -> Client | `presence:state`, `presence:join`, `presence:leave`, `presence:role` | Collaborator presence lifecycle |
| Server -> Client | `access:updated`, `access:revoked` | Live RBAC role changes & removals |
| Server -> Client | `comment:*`, `ai:*`, `notification:new` | Live comments, AI job progress, and private notifications |

## 5. Concurrent Edits & Conflict Resolution
- **Different objects:** Distinct map keys never collide.
- **Different fields on the same object:** Because each field sits inside a nested `Y.Map`, moving `(x, y)` on Browser A while editing `text` on Browser B merges cleanly with zero lost edits.
- **Same field concurrently:** Yjs resolves ties deterministically using Lamport clocks / client IDs so every replica converges identically.
- **Server sanitization:** Every incoming update is sanitized (`sanitizeCrdtObject`) before persistence so malformed coordinates, negative sizes (except signed connectors), or unknown types cannot corrupt MySQL.
- **AI Edits:** `applyAiMutation` updates only targeted fields (`x`, `y`, `w`, `h`, `color`, `zIndex`) so concurrent user text edits remain intact both on apply and on Undo.

## 6. Offline Editing & Reconnection (`public/js/board/realtime-sync.js`)
1. When offline or before initial `yjs:sync` finishes, local mutations are applied immediately to the canvas and captured in `offlinePatchObjects`, `offlinePatchDeletes`, and `offlinePatchMeta`.
2. Pending offline queues/patches are persisted to `localStorage` (`mirro_offline_queue:<boardId>`, `mirro_offline_patches:<boardId>`) so refreshes do not lose edits.
3. On reconnect, the client waits for the fresh server `yjs:sync` state **first** (preventing throwaway clock mismatches / `pendingStructs`), replays queued patches onto the synced `Y.Doc`, transmits resulting deltas, and clears `localStorage` only after `yjs:ack`.

```mermaid
flowchart TD
    Edit[User Edits Offline]
    Local[Update Canvas Immediately]
    Store[Save Patch in localStorage]
    Recon[WebSocket Reconnects]
    Sync[Receive Fresh yjs sync]
    Replay[Replay Offline Patches onto Synced Doc]
    Send[Send yjs update to Server]
    Ack[Receive yjs ack and Clear Storage]

    Edit --> Local
    Local --> Store
    Store --> Recon
    Recon --> Sync
    Sync --> Replay
    Replay --> Send
    Send --> Ack
```

## 7. API & CRDT Integration
REST endpoints (`POST /api/boards/:boardId/objects`, `PATCH .../:id`, `DELETE .../:id`, `POST .../batch`, and `PATCH .../background`) commit to MySQL and then call `defaultRoomManager.applyRestMutation(boardId, ...)`. That helper executes a Yjs transaction with origin `'rest-sync'`, captures the delta, and broadcasts `yjs:update` to every connected browser (and Redis Pub/Sub if enabled). Connected browsers therefore see API-driven changes live without refreshing.

## 8. Multi-Instance Scaling (Redis Pub/Sub)
- **Single-instance default:** If `REDIS_URL` is unset, `createRedisPubSub` stays a clean no-op with zero Redis connection overhead.
- **Multi-instance mode (`REDIS_URL` set):** `realtime.pubsub.js` creates dedicated publish/subscribe clients on channel `${REDIS_CHANNEL_PREFIX}:events` (default `mirro:rt:events`), wraps messages with `instanceId` to drop self-echoes, and relays:
  - `board:event` (including `yjs:update`, applied to active rooms with origin `'redis-sync'` so DB/log observers don't double-write),
  - `access:change` (live role updates/revocations across nodes), and
  - `user:notify` (private notifications to users connected to another node).
- **TLS Hardening:** `normalizeRedisUrl` auto-upgrades `.upstash.io` URLs to `rediss://`, strips accidental `redis-cli` prefixes, enables TCP keepalive + 30-second pings, caps reconnect backoff (10 retries), and throttles repeated error logs.
- **Scaling limitation:** Ephemeral presence cursors remain in-memory per gateway instance; sticky sessions or moving presence to Redis would be required for full global cursor sharing across nodes under heavy multi-instance load.

## Related Documentation
- [06-CANVAS-DOCUMENTATION.md](./06-CANVAS-DOCUMENTATION.md)
- [08-PERSISTENCE-AND-HISTORY.md](./08-PERSISTENCE-AND-HISTORY.md)
- [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md) (SD-12 to SD-18)
