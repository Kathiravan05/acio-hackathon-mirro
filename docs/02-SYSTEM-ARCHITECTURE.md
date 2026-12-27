# 02 — System Architecture

## 1. High-Level Architecture
Mirro runs as a single Node.js HTTP server (`server.js`) that serves static browser assets, REST API routes (`src/app.js`), and WebSocket endpoints (`src/modules/realtime/realtime.gateway.js`) on the same port (`PORT`, default `3000`).

Persistent state is stored in MySQL 8+ / MariaDB (`sql/schema.sql`). Optional cross-instance realtime fan-out uses Redis Pub/Sub (`REDIS_URL`). Server-side AI requests go through `@google/genai` (`src/modules/ai/ai.gemini.js`).

```mermaid
flowchart TD
    Browser[Browser Client HTML CSS JS Canvas Yjs]
    HTTP[Express 5 REST API and Static Server]
    WS[WebSocket Gateway ws]
    Rooms[Room Manager In-Memory Yjs Docs]
    AIWorker[Bounded Async AI Worker Queue]
    MySQL[MySQL or MariaDB Database]
    Redis[Redis PubSub Optional]
    Gemini[Google Gemini API]

    Browser -->|HTTP REST and Assets| HTTP
    Browser -->|WebSocket Sync and Presence| WS
    HTTP --> Rooms
    HTTP --> MySQL
    HTTP --> AIWorker
    WS --> Rooms
    WS --> Redis
    Redis --> WS
    Rooms --> MySQL
    AIWorker --> Gemini
    AIWorker --> Rooms
    AIWorker --> MySQL
```

## 2. Frontend Architecture
The frontend (`public/`) uses plain HTML pages, modular CSS, and Vanilla JavaScript with zero build step:
- **Pages:** `login.html`, `signup.html`, `dashboard.html`, `board.html`, `share.html`.
- **Core Helpers:** `public/js/core/api.js` (Bearer token HTTP client) and `public/js/core/undo.js` (keyboard/button undo coordination).
- **Board Engine (`public/js/board/`):** `state.js`, `geometry.js`, `renderer.js` (HiDPI Canvas 2D), `hit-testing.js`, `editor.js`, `interactions.js`, `layers-stack.js`, `presence.js`, `realtime-sync.js` (client Yjs + offline queue), `api-sync.js`, `export.js`, `init.js`.
- **UI Components (`public/js/components/`):** `share.js`, `history.js`, `comments.js`, `notifications.js`, `logs.js`, `confirm.js`, `ai-facilitator.js`.
- **Vendor Bundle:** `public/js/vendor/yjs.min.js`.

```mermaid
flowchart LR
    UI[Board UI Components]
    State[Board State and History]
    Canvas[Canvas 2D Renderer]
    ClientYjs[Client Yjs and Offline Queue]
    ApiClient[Fetch API Client]
    WsClient[WebSocket Client]

    UI --> State
    UI --> ApiClient
    State --> Canvas
    State --> ClientYjs
    ClientYjs --> WsClient
    WsClient --> ClientYjs
```

## 3. Backend Architecture
The backend (`src/`) uses feature-based modules separating routes, controllers, services, validation, and MySQL models:
- **Entry & Assembly:** `server.js` creates the HTTP server, attaches the WebSocket gateway, and verifies the MySQL connection; `src/app.js` mounts JSON body parsers (`8mb` for `/ai/voice`, `1mb` global), static files, clean HTML routes, 13 feature routers, and `errorMiddleware`.
- **Shared Core:** `src/config/env.js`, `src/database/pool.js`, `src/constants/board.constants.js`, `src/middleware/auth.middleware.js`, `src/middleware/async-handler.js`, `src/middleware/error.middleware.js`, `src/utils/*`.
- **Feature Modules (`src/modules/`):** `authentication`, `workspaces`, `templates`, `boards`, `objects`, `sharing`, `logs`, `history`, `comments`, `notifications`, `realtime`, `eval`, `ai`, `health`.

## 4. Authentication & Workspace/Board Architecture
- `src/middleware/auth.middleware.js` validates `Authorization: Bearer <token>` against SHA-256 hashed rows in `sessions` and checks expiration (`expires_at > Date.now()`).
- `requireBoardRole(minRole)` and `requireBoardAccess(minRole)` enforce numeric rank checks (`viewer=1`, `commenter=2`, `editor=3`, `owner=4`) using `ROLE_RANK` in `src/constants/board.constants.js`.
- Workspaces group boards (`boards.workspace_id`) and track membership in `workspace_members`. Board access itself is always controlled by `board_members` and `boards.owner_id`.

```mermaid
flowchart TD
    Req[Incoming HTTP Request]
    Auth[requireAuth Bearer Token Lookup]
    Sess[MySQL sessions Table]
    RBAC[requireBoardRole Rank Check]
    Members[MySQL board_members Table]
    Ctrl[Feature Controller and Service]

    Req --> Auth
    Auth --> Sess
    Auth --> RBAC
    RBAC --> Members
    RBAC --> Ctrl
```

## 5. Realtime Collaboration Architecture
- `src/modules/realtime/realtime.gateway.js` attaches two WebSocket paths onto the shared HTTP server using `noServer: true` upgrade handling:
  - `/ws/boards/:boardId` — CRDT sync, live cursors, selection, transforms, board events (comments, AI jobs), and access revocation notices.
  - `/ws/notifications` — Private per-user real-time notifications stream.
- `src/modules/realtime/realtime.auth.js` authenticates WebSocket upgrades with a single merged SQL query for session + board role lookup.
- `src/modules/realtime/realtime.rooms.js` lazily creates one in-memory `Y.Doc` room per active board, sanitizes every incoming mutation, debounces MySQL persistence, broadcasts deltas, and evicts idle rooms.
- `src/modules/realtime/realtime.pubsub.js` optionally relays `board:event`, `access:change`, and `user:notify` messages over Redis Pub/Sub when `REDIS_URL` is configured (filtering self-echoes by `instanceId`).

```mermaid
flowchart LR
    ClientA[Browser A]
    ClientB[Browser B]
    GW[WebSocket Gateway]
    Room[Board Yjs Room]
    Pres[Presence Tracker]
    Bus[Redis PubSub Optional]

    ClientA -->|yjs update and cursor| GW
    GW --> Room
    GW --> Pres
    Room -->|broadcast delta| GW
    GW -->|yjs update and presence| ClientB
    GW -->|relay events| Bus
    Bus -->|remote events| GW
```

## 6. Database Persistence Architecture
- Direct REST CRUD mutations (`src/modules/objects/object.service.js`) write to MySQL `board_objects` and immediately inject the change into any active Yjs room via `defaultRoomManager.applyRestMutation(...)`.
- WebSocket CRDT mutations update the in-memory `Y.Doc` first, then flush asynchronously in a single-flight loop (`flushRoom`) to:
  - `board_updates` (incremental binary Yjs deltas),
  - `board_objects` (normalized queryable mirror table),
  - `board_snapshots` (compacted baseline updated after `40` updates or `512 KB` of deltas), and
  - `activity_logs` (grouped human-readable events).
- Named, automatic, and pre-AI backups are stored in `board_versions` (gzip-compressed binary blobs).

```mermaid
flowchart TD
    Edit[CRDT or AI Mutation]
    Doc[In-Memory Yjs Doc]
    Queue[Single-Flight Flush Loop]
    Updates[board_updates Table]
    Objects[board_objects Table]
    Snap[board_snapshots Table]
    Logs[activity_logs Table]

    Edit --> Doc
    Doc --> Queue
    Queue --> Updates
    Queue --> Objects
    Queue --> Logs
    Queue -->|Threshold Reached| Snap
```

## 7. Comments, Notifications & AI Worker Architecture
- **Comments & Notifications:** `comment.service.js` stores threads in `board_comments`, resolves `@mentions` against `board_members`, inserts private rows in `notifications`, broadcasts `comment:*` events to the board room, and pushes live `notification:new` messages to mentioned users' notification sockets.
- **Background AI Worker:** `src/modules/ai/ai.worker.js` provides an in-process bounded async queue (no external broker required). Jobs are persisted in `ai_jobs`, executed against Gemini (`ai.gemini.js`), applied atomically to the board room (`applyAiMutation`), and streamed live via `ai:progress`, `ai:completed`, `ai:updated`, and `ai:failed` WebSocket events.

```mermaid
flowchart LR
    User[Board User]
    CommentSvc[Comment Service]
    NotifSvc[Notification Service]
    DB[MySQL Tables]
    BoardWS[Board WebSocket]
    UserWS[Notifications WebSocket]

    User -->|Post Comment with Mention| CommentSvc
    CommentSvc --> DB
    CommentSvc -->|comment created| BoardWS
    CommentSvc --> NotifSvc
    NotifSvc --> DB
    NotifSvc -->|notification new| UserWS
```

## Related Documentation
- [03-TECHNOLOGY-STACK.md](./03-TECHNOLOGY-STACK.md)
- [04-DATABASE-DOCUMENTATION.md](./04-DATABASE-DOCUMENTATION.md)
- [07-REALTIME-CRDT-DOCUMENTATION.md](./07-REALTIME-CRDT-DOCUMENTATION.md)
- [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md)
