# Mirro — System Design Documentation

System design for **Mirro** (`acio-hackathon-mirro`), covering **implemented M1–M5 architecture and behavior only**.

---

## 1. High-Level Design (HLD)

### 1.1 Business & Functional Requirements
- **Accounts & Workspaces (M1):** Sign up, sign in, sign out, auto-provisioned `Personal` workspace, workspace CRUD, safe workspace deletion (migrating boards to a fallback workspace), and private workspace name isolation on shared boards.
- **Boards & Templates (M1):** Create blank or MySQL template-seeded boards, rename/move boards, customize board canvas background hex color, delete boards, and search/filter owned vs shared boards.
- **Whiteboard Canvas Engine (M2):** HiDPI Canvas 2D viewport with infinite pan/zoom, 7 object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), multi-select marquee, move/resize/rotate/endpoint drag, typography (`5` fonts, size, bold, italic, alignment), atomic frame+children mirroring (`flipX`/`flipY`), persistent `z_index` layering with hidden-object picker, and per-user Undo/Redo.
- **Collaboration & Auditability (M1):** Per-board RBAC (`owner > editor > commenter > viewer`), email member invites, expiring invite links (`/share/:token`), Access Denied view, shared board activity feed (`activity_logs`), and private account audit trail (`user_audit_logs`).
- **Real-Time Collaboration & Presence (M3):** Same-port WebSocket gateway (`WS /ws/boards/:boardId`), lazy `Y.Doc` rooms seeded from MySQL, conflict-free concurrent CRDT edits, REST→CRDT live broadcast bridge, offline edit queuing with automatic reconnect flush, per-user local-origin `Y.UndoManager`, ephemeral live presence avatars (deduplicated per user across tabs), throttled world-space cursors (`35ms` emit, `15s` stale expiry), and live remote object selection/editing outlines with collaborator badges (`Name` / `Name · editing`).
- **Persistence, Snapshots & Version History (M4):** Incremental Yjs delta log (`board_updates`), compacted snapshots (`board_snapshots`) with automatic compaction (40 updates or 512 KB), saved restore points (`board_versions`, capped at 30/board) with reversible pre-restore safety backup, in-place object upsert + delete-removed (retaining `board_comments.object_id`), live WebSocket room sync + `comment:reload` broadcast to all tabs, safe **History** slide-over drawer (`public/js/components/history.js`), and 2,000-object scale tuning (`429ms` snapshot load, pan-time occlusion guard).
- **Threaded Comments, `@mentions` & Notifications (M5):** Object-anchored and canvas-pinned threaded discussions (`board_comments`) stored in MySQL outside the Yjs canvas doc so `commenter` users never need object-edit rights; object-scoped `This object` drawer tab (no left-rail Comment tool icon), default-collapsed replies, hover/click canvas highlight, red pending `@` badge, broadcast live over WebSocket (`comment:created`/`updated`/`deleted`/`resolved`/`reload`). Supports `@all`/`@everyone` broadcast mentions (excluding author), blocks self-mentions (`400`), disambiguates duplicate names by email (`400` on ambiguous handle), strictly rejects non-board `@mentions` (HTTP `400` `"User is not part of this board: @..."` with zero external notifications or account-existence leaks), and pushes private per-user **Bell notifications** (`notifications`) and `boards:changed` updates live via `notifyUser` across both board sockets and `WS /ws/notifications` on the Dashboard.

### 1.2 Non-Functional Requirements
- **Memory Budget:** Runs within **160–256 MB RAM** (`--max-old-space-size=160` / `256`, `mysql2` `connectionLimit: 5`).
- **Zero Frontend Build Step:** Plain HTML/CSS/Vanilla JS plus self-hosted `public/js/vendor/yjs.min.js` (`91.9 KB`) avoids runtime bundler overhead and CDN dependencies.
- **Smooth Canvas Rendering:** Viewport culling skips off-screen objects for large boards (2,000+ objects).
- **Security:** Salted `scrypt` password hashes, SHA-256 session digests, parameterized SQL, DOM `textContent` XSS safety, and server-side RBAC enforcement on both REST and WebSocket/CRDT layers.

### 1.3 HLD Diagram & Realtime Transport

- **Diagram (standalone page):** [HLD & Data Flow Diagram](./diagrams/hld-data-flow.md)
- **Realtime Stack:** Built-in `ws` + `yjs` CRDT rooms inside the same Node process (zero third-party SaaS APIs).

---

## 2. Low-Level Design (LLD)

### 2.1 Module Responsibilities & Request Flow

| Layer | File Pattern | Responsibility |
| --- | --- | --- |
| **Entry & Assembly** | `server.js`, `src/app.js` | Boots HTTP + same-port WebSocket gateway, checks DB connectivity, registers `SIGINT`/`SIGTERM` graceful shutdown (flushes active rooms), mounts JSON parser (`1mb`), static `public/`, 6 HTML routes, 12 HTTP API routers, and `errorMiddleware`. |
| **HTTP Middleware** | `src/middleware/*.js` | `asyncHandler` forwards rejected promises; `requireAuth` validates SHA-256 Bearer tokens; `requireBoardRole(minRole)` checks `board_members`; `errorMiddleware` logs errors and returns safe `500 JSON`. |
| **Feature Modules** | `src/modules/<domain>/` | Split into `*.routes.js`, `*.controller.js`, `*.validation.js` (where needed), `*.service.js`, and `*.model.js` (13 domain modules total: 12 REST domains incl. `history`, `comments`, `notifications` + `realtime`). |
| **History Layer (`M4`)** | `src/modules/history/history.*.js` | Lists version metadata without blobs, saves manual/auto/pre-restore checkpoints (capped at 30/board), compacts deltas into `board_snapshots`, and executes reversible atomic restore + live room sync. |
| **Comments Layer (`M5`)** | `src/modules/comments/comment.*.js` | Threaded object-anchored and canvas-pinned CRUD + resolve/reopen, `@all`/`@everyone` expansion (excluding author), strict board-member `@mention` validation (`400` on non-member, self-mention, or ambiguous duplicate-name handle), WS room broadcast (`broadcastBoardEvent`), and recipient-scoped notifications. |
| **Notifications Layer (`M5`)** | `src/modules/notifications/notification.*.js` | Lists user-scoped bell alerts (`1..100`, default `40`) + unread count, marks one or all read, and pushes live `notification:new` / `boards:changed` WS frames via `notifyUser` (also invoked by `share.service.js` for invites, role changes, and member removal). |
| **Realtime Layer (`M3–M5`)** | `src/modules/realtime/realtime.*.js` | `realtime.auth.js` (shared `authenticateSession`, board WS upgrade auth/RBAC, and `authenticateUserSocket` for `/ws/notifications`), `realtime.gateway.js` (`ws` server, `userSockets` registry, `/ws/notifications` with zero Yjs room RAM, heartbeats, frame routing, `notifyUser` across board + dashboard tabs), `realtime.rooms.js` (lazy `Y.Doc` lifecycle, `180ms` flush, delta append + auto-compact, `15s` eviction, `replaceRoomState`, `broadcastBoardEvent` incl. `comment:reload`, `notifyUser`), `realtime.sync.js` (snapshot fast-path seeding, fallback, object sanitization, transactional flush), `realtime.presence.js` (in-memory cursor/tool/selection/avatar registry). |
| **Canvas Realtime & Social Client** | `public/js/vendor/yjs.min.js`, `public/js/board/realtime-sync.js`, `public/js/board/presence.js`, `public/js/components/comments.js`, `public/js/components/notifications.js`, `public/js/pages/dashboard.js` | Self-hosted Yjs bundle, pending-update queue + reconnect flush, local-origin `Y.UndoManager` (`captureTimeout: 0`), deduplicated avatar stack, remote cursors & selections, on-canvas comment pins with red pending `@` badge and hover/click highlight, **Comments** slide-over drawer (`This object` tab, collapsed replies, `@all` + email-disambiguated autocomplete, `comment:reload` sync), reusable **Bell** inbox widget, and live Dashboard `/ws/notifications` listener. |
| **Pure Utilities** | `src/utils/*.js`, `src/constants/*.js` | Zero-DB helpers: `crypto.js`, `validation.js`, `board-geometry.js`, `format.js`, plus DB helper `logger.js`. |

### 2.2 Sequence Diagram — Batch Mutation & Undo Transaction

- **Diagram (standalone page):** [Batch Mutation & Undo Sequence Diagram](./diagrams/batch-undo-sequence.md)

### 2.3 Error-Handling Design
- Validation failures and business rule violations return explicit `{ status, body: { error } }` tuples (`400`, `401`, `403`, `404`, `409`).
- Unhandled async route errors propagate via `asyncHandler` to `errorMiddleware`, which logs server-side and responds with `{ error: "Internal server error" }` (`500`) without leaking SQL details.
- Activity and audit logging (`src/utils/logger.js`) wrap inserts in `try/catch` so a log failure never rolls back a core user operation.

---

## 3. Runtime Limits & Sizing

| Area | Implemented Value |
| --- | --- |
| **Process Runtime** | Single Node.js 22 process (`--max-old-space-size=160` on low-RAM hosts) |
| **MySQL Connection Pool** | `mysql2/promise` with `connectionLimit: 5`, `utf8mb4` |
| **JSON Request Body Cap** | `1mb` (Express `express.json`) |
| **Batch Mutation Cap** | Max `500` updates and `500` deletes per `POST /objects/batch` call |
| **Log Query Cap** | `limit=1..200` (default `50`) on `/logs` and `/audit-logs` |
| **WebSocket Payload Cap** | `maxPayload: 256 KB` (`200 KB` max CRDT update) |
| **Board Room Concurrency Cap** | `maxClientsPerBoard: 64` (returns HTTP `503` when full) |
| **CRDT Flush & Room Eviction** | `180ms` debounced MySQL flush; `15s` idle room eviction after last user leaves |
| **Snapshot Auto-Compaction (`M4`)** | Compact at `40` updates or `512 KB` uncompacted deltas |
| **Version History Cap (`M4`)** | Max `30` saved versions per board (`pruneOldVersions`) |
| **Presence Cursor Timing** | `35ms` client emit throttle; `15s` idle cursor expiry |
| **Comment & Notification Limits (`M5`)** | Max `2000` chars/comment, max `20` `@mentions`/comment, `140`-char alert preview, `limit=1..100` (default `40`) on `/api/notifications` |

> **Why `40` updates or `512 KB`?** Rewriting the full snapshot blob on every edit (up to ~`1 MB` on a 2,000-object board) would add heavy MySQL write load, while letting hundreds of deltas accumulate would slow down room startup. Compacting at `40` updates or `512 KB` (whichever comes first) keeps routine saves tiny and bounds startup replay to at most ~39 small deltas. Both thresholds are named constants (`COMPACTION_UPDATE_THRESHOLD`, `COMPACTION_BYTE_THRESHOLD`) and can be tuned easily.
>
> **Restore Clock Continuity (`M4`):** When restoring a version on a live room, the server mutates the active `Y.Doc` first (deferring broadcast), persists the post-restore live `Y.Doc` state into `board_snapshots` so connected tabs keep continuous Yjs vector clocks across server restarts, reverts the live room if the DB write fails, and broadcasts only after commit. On room load, `seedRoomDocFromDb` also checks for missing Yjs clock dependencies (`pendingStructs` / `pendingDs`) and falls back to `board_objects` so no saved object is ever hidden.

---

## 4. Client Caching

- **Session & Profile (`sessionStorage`):** Auth token and cached user profile live in browser `sessionStorage` (`public/js/core/api.js`) per tab, allowing multi-user/multi-role testing in separate tabs.
- **Static Assets:** Express `express.static` serves `public/` with standard `ETag`/`Last-Modified` conditional caching.
- No server-side cache layer is used; REST reads query MySQL directly.

---

## 5. Security Design

- **Diagram (standalone page):** [Security Design Diagram](./diagrams/security-design.md)

- **Authentication & Password Storage:** Salted `scrypt` (`crypto.randomBytes(16)` + `crypto.scrypt` keylen `64`) verified via `crypto.timingSafeEqual` (`src/utils/crypto.js`).
- **Session Management:** 256-bit random tokens (`makeToken()`), storing **only the SHA-256 hash** in `sessions.token_hash` with `BIGINT` expiry timestamps (`7` days).
- **HTTP Authorization (RBAC):** Server-side `requireBoardRole(minRole)` middleware enforces `viewer < commenter < editor < owner`. Share links explicitly block `owner` role assignment (`ALLOWED_SHARE_ROLES`).
- **SQL Injection Defense:** 100% parameterized `?` queries via `mysql2` (audited by automated test `TC_DB_008`).
- **XSS & Open-Redirect Defense:** UI renders user strings via `.textContent` / `.value`; `?next=` redirects only permit relative paths starting with `/` and not `//`.
- **Cross-User Privacy:** Shared board listings mask the owner's private `workspaceName` via `LEFT JOIN workspace_members`; `user_audit_logs` queries strictly filter `WHERE user_id = req.user.id`.
- **Input Clamping & Validation:** Strict allowlists (`ALLOWED_TYPES`, `ALLOWED_FONTS`, `ALLOWED_TEXT_ALIGNS`, `ALLOWED_TEXT_VALIGNS`), hex color checks, coordinate/dimension clamping, and batch size caps (`500`).
- **Environment Protection:** Secrets live in `.env` (`.gitignore`), and `ENABLE_EVAL_HOOKS` defaults to `false`.
- **WebSocket & CRDT Security (`M3–M5`):** Both `WS /ws/boards/:boardId` and `WS /ws/notifications` verify SHA-256 session tokens (`Authorization: Bearer` or `?token=`), returning `401` on missing/invalid/expired sessions; board upgrades also verify `board_members` membership (`403`/`404`/`503`). `/ws/notifications` allocates zero Yjs room RAM. Server enforces `role >= editor` for CRDT writes and `owner`-only for `meta.name` renames, updates/revokes open socket permissions live (`access:updated`, `access:revoked` close `4003`), runs `sanitizeCrdtObject`, clamps cursors via `sanitizeCursor` (`[-100000, 100000]`), allowlists `tool` via `sanitizeTool` (9 tools), sanitizes `presence:selection` IDs (`50` max, stripped for `viewer`) and `presence:transform` geometry (`50` max, stripped for `viewer`), and never sends emails or tokens in `presence:*` payloads.
- **Comments & Notifications Security (`M5`):** Non-members receive `403` on comment reads/writes; `viewer` is read-only (`403` on write/reply/resolve); only comment author or board `owner` can edit/delete. `@mentions` are matched exclusively against current `board_members`: unknown or non-member tokens return HTTP `400` `"User is not part of this board: @..."` without creating notifications or revealing whether the email exists in Mirro, self-mentions return HTTP `400` `"You cannot mention yourself."` (and `@all`/`@everyone` automatically excludes the author), and ambiguous duplicate-name handles return HTTP `400` requiring exact email selection. Notification queries and read actions strictly scope `WHERE user_id = req.user.id`, live `notification:new` / `boards:changed` WS pushes deliver only to sockets matching the recipient `userId`, and all comment/notification strings render via `.textContent`.

---

## 6. Performance Design

- **HiDPI Canvas Viewport Culling (`public/js/board/renderer.js`):** Skips drawing off-screen objects outside the visible world bounds and skips $O(N^2)$ hidden-object overlap grouping above `250` objects or during active pan.
- **Composite DB Indexes:** `idx_objects_board_z (board_id, z_index)`, `idx_board_updates_seq (board_id, seq_num)`, `idx_board_versions_time (board_id, created_at)`, `idx_activity_board_time (board_id, created_at)`, `idx_audit_user_time (user_id, created_at)`, `idx_comments_board_time (board_id, created_at)`, `idx_comments_object (board_id, object_id)`, `idx_comments_parent (parent_id)`, and `idx_notifications_user_time (user_id, is_read, created_at)`.
- **Single Transaction Batching:** Multi-object moves, frame mirrors, and layer reorders send one `POST /objects/batch` call instead of `N` HTTP round-trips.
- **Debounced CRDT Persistence & Snapshot Hydration:** Rapid edits merge in memory, flush together after `180ms`, append compacted deltas, and re-hydrate boards from `board_snapshots` in `429ms` at 2,000 objects.
- **Log Query Caps:** `parseLogLimit` caps `/logs` and `/audit-logs` at `1..200` rows.

---

## 7. Reliability and Fault Tolerance

- **ACID Transactions:** Multi-step mutations (`createBoardWithObjects`, `deleteWorkspaceAndMoveBoards`, `batchMutateBoardObjects`, `createEvalSession`, CRDT flush, snapshot compaction, and version restore) run inside MySQL `BEGIN ... COMMIT` blocks with automatic `ROLLBACK` on error and `conn.release()` in `finally`.
- **Health Check:** `GET /api/health` returns `{ ok: true, evalHooksEnabled }`.
- **Schema Consistency:** All 16 tables, M2 object columns, M4 snapshot/version tables, and M5 comment/notification tables live in `sql/schema.sql` using `CREATE TABLE IF NOT EXISTS` (zero `ALTER TABLE` statements).
- **Graceful Shutdown (`M3`):** `server.js` traps `SIGINT`/`SIGTERM`, flushes dirty active `Y.Doc` rooms to MySQL, closes the WebSocket gateway, and shuts down the HTTP server cleanly.

---

## 8. Core Design Patterns Used

| Pattern | How Mirro Uses It |
| --- | --- |
| **Modular Monolith** | Single Node 22 process split cleanly into 13 domain modules under `src/modules/` (no CORS or extra network hops). |
| **ACID Transactions** | Protects template board creation, workspace deletion board migration, batch object mutations, and CRDT DB flushes. |
| **Idempotent SQL & Updates** | `CREATE TABLE IF NOT EXISTS`, `INSERT IGNORE`, `ON DUPLICATE KEY UPDATE` CRDT flush, and `PATCH` updates. |
| **CRDT Eventual Convergence (`Yjs`)** | Per-board `Y.Doc` (`objects` + `meta` maps) merges concurrent field edits and offline pending deltas deterministically across peers. |
| **Domain Audit Logs** | Shared `activity_logs` per board and private `user_audit_logs` per account, written best-effort without blocking core edits. |
