# Mirro — System Design Documentation

Comprehensive software architecture and distributed systems design for **Mirro** (`acio-hackathon-mirro`), explicitly distinguishing **currently implemented (M1–M2)** behavior from **proposed / planned (M3–M6)** recommendations.

---

## 1. High-Level Design (HLD)

### 1.1 Business & Functional Requirements
- **Accounts & Workspaces:** Sign up, sign in, sign out, auto-provisioned `Personal` workspace, workspace CRUD, safe workspace deletion (migrating boards to a fallback workspace), and private workspace name isolation on shared boards.
- **Boards & Templates:** Create blank or MySQL template-seeded boards, rename/move boards, customize board canvas background hex color, delete boards, and search/filter owned vs shared boards.
- **Whiteboard Canvas Engine (M2):** HiDPI Canvas 2D viewport with infinite pan/zoom, 7 object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), multi-select marquee, move/resize/rotate/endpoint drag, typography (`5` fonts, size, bold, italic, alignment), atomic frame+children mirroring (`flipX`/`flipY`), persistent `z_index` layering with hidden-object picker, and per-user 50-step Undo/Redo.
- **Collaboration & Auditability:** Per-board RBAC (`owner > editor > commenter > viewer`), email member invites, expiring invite links (`/share/:token`), Access Denied view, shared board activity feed (`activity_logs`), and private account audit trail (`user_audit_logs`).

### 1.2 Non-Functional Requirements
- **Memory Budget:** Fits inside **2 GB RAM** locally and **160–256 MB RAM** cloud containers (`--max-old-space-size=256` / `160`, `mysql2` `connectionLimit: 5`).
- **Zero Frontend Build Step:** Plain HTML/CSS/Vanilla JS eliminates bundler memory and build pipeline latency.
- **Smooth Canvas Rendering:** Viewport culling skips off-screen objects for 2,000+ object boards.
- **Security:** Salted `scrypt` password hashes, SHA-256 session digests, parameterized SQL everywhere, DOM `textContent` XSS safety, and server-side RBAC enforcement.

### 1.3 HLD Diagram & Data Flow

```mermaid
flowchart LR
  Client["Browser Client<br/>HTML + Modular CSS/JS + Canvas 2D"]
  Express["Express 5 Modular Monolith<br/>server.js -> src/app.js -> 9 Modules"]
  MySQL[("MySQL 8 / MariaDB<br/>11 Tables - pool limit 5")]

  Client -->|"1. HTTPS JSON + Bearer Token"| Express
  Express -->|"2. requireAuth + requireBoardRole"| Express
  Express -->|"3. Service + Parameterized SQL / Tx"| MySQL
  MySQL -->|"4. Result Rows"| Express
  Express -->|"5. JSON Payload / Clean HTML"| Client
```

- **External Integrations:** None in M1–M2. M3 plans `ws` + `yjs` CRDT rooms; M6 plans async AI facilitator actions.

---

## 2. Low-Level Design (LLD)

### 2.1 Module Responsibilities & Request Flow

| Layer | File Pattern | Responsibility |
| --- | --- | --- |
| **Entry & Assembly** | `server.js`, `src/app.js` | Boots HTTP listener, runs `verifyDatabaseConnection()`, mounts JSON parser (`1mb`), static `public/`, 6 HTML routes, 9 API routers, and `errorMiddleware`. |
| **Middleware** | `src/middleware/*.js` | `asyncHandler` forwards rejected promises; `requireAuth` validates SHA-256 Bearer tokens; `requireBoardRole(minRole)` checks `board_members`; `errorMiddleware` logs errors and returns safe `500 JSON`. |
| **Feature Modules** | `src/modules/<domain>/` | Split into `*.routes.js`, `*.controller.js`, `*.validation.js` (where needed), `*.service.js`, and `*.model.js`. |
| **Pure Utilities** | `src/utils/*.js`, `src/constants/*.js` | Zero-DB domain rules: `crypto.js`, `validation.js`, `board-geometry.js`, `format.js`, plus DB helper `logger.js`. |

### 2.2 Sequence Diagram — Batch Mutation & Undo Transaction

```mermaid
sequenceDiagram
  autonumber
  participant Canvas as Browser Canvas - interactions.js
  participant Undo as UndoManager - core/undo.js
  participant API as Express Router + AuthMW
  participant Svc as object.service.js
  participant DB as MySQL Pool Tx

  Canvas->>API: POST /api/boards/:id/objects/batch (updates, deleteIds)
  API->>API: requireAuth() + requireBoardRole('editor')
  API->>Svc: batchMutateBoardObjects()
  Svc->>Svc: validateBatchPayload() (max 500, enum allowlists)
  alt Validation fails
    Svc-->>API: 400 Bad Request
    API-->>Canvas: JSON error (no DB connection acquired)
  else Valid batch
    Svc->>DB: getConnection() + beginTransaction()
    loop Each update item
      Svc->>DB: SELECT type, w, h + UPDATE board_objects
    end
    opt deleteIds non-empty
      Svc->>DB: DELETE FROM board_objects WHERE id IN (...)
    end
    Svc->>DB: UPDATE boards SET updated_at = CURRENT_TIMESTAMP
    Svc->>DB: COMMIT
    Svc->>DB: logActivity() (best-effort)
    Svc-->>API: 200 ok true, updated, deleted
    API-->>Canvas: Apply response and push inverse to Undo
    Canvas->>Undo: push undo and redo handlers
  end
```

### 2.3 Error-Handling Design
- Validation failures and business rule violations return explicit `{ status, body: { error } }` tuples (`400`, `401`, `403`, `404`, `409`).
- Asynchronous route errors propagate via `asyncHandler` (`src/middleware/async-handler.js`) to `errorMiddleware` (`src/middleware/error.middleware.js`), which logs stack traces server-side and responds with `{ error: "Internal server error" }` (`500`) without leaking SQL details.
- Activity and audit logging (`src/utils/logger.js`) wrap inserts in `try/catch` so a transient log failure never rolls back a core user operation.

---

## 3. Scalability

| Aspect | Currently Implemented (M1–M2) | Future Recommendations (M3+) |
| --- | --- | --- |
| **Stateless Application Tier** | **Implemented for REST:** Sessions live in MySQL `sessions` rather than Node memory, allowing multiple HTTP instances behind a load balancer. | Add sticky routing or Redis Pub/Sub when M3 WebSocket `Y.Doc` rooms hold live collaborative state in memory. |
| **Vertical Scaling** | Runs comfortably under `--max-old-space-size=160` (`160–256 MB` RAM) with `connectionLimit: 5`. | Increase Node heap (`--max-old-space-size=512+`) and pool size (`15–25`) as concurrent users increase. |
| **Horizontal Scaling & Load Balancing** | Single Node process currently assumed; HTTP REST endpoints are already horizontally scalable. | Run multiple Node workers behind Nginx/ALB with Redis-backed pub/sub for WebSocket room fan-out. |
| **Database Scaling / Sharding** | Single MySQL/MariaDB primary instance; indexed lookups on `sessions`, `board_members`, `activity_logs`, `user_audit_logs`. | Add read replicas for heavy `GET /objects` / `GET /logs` reads, or shard `board_objects` & `activity_logs` by `board_id` at high scale. |
| **Primary Bottlenecks** | Full board object reload (`GET /objects`) and per-item `UPDATE` loop inside batch transactions. | M3 CRDT delta sync (`yjs`) + M4 snapshot compaction eliminates full board reloads. |

---

## 4. Rate Limiting

- **Current Status:** **Not yet implemented in Express middleware.** Request volume is bounded today only by Express JSON body size (`1mb`), batch array size (`500` items max in `object.validation.js`), and log query cap (`limit=1..200` in `log.controller.js`).
- **Why Required:** Protects `/api/auth/login` and `/api/auth/register` from credential stuffing/brute-force attacks, and prevents `/api/boards/:boardId/objects/batch` spam from exhausting MySQL pool connections (`5`).
- **Algorithm Comparison (Proposed):**
  - *Fixed Window:* Simple counter per IP/key per minute; edge bursts possible at window boundaries.
  - *Sliding Window:* Accurate request tracking across rolling intervals; slightly higher memory cost.
  - *Token Bucket:* Best for whiteboard bursts (allows quick drawing bursts while enforcing average refill rate).
  - *Leaky Bucket:* Smooths writes to a fixed drain rate toward MySQL.
- **Recommended Implementation:** Mount an HTTP `429 Too Many Requests` middleware (`Retry-After` header) using **Sliding Window** on `/api/auth/*` (e.g., 10 req/min/IP) and **Token Bucket** on `/api/boards/:id/objects*` backed by Redis in multi-instance deployments.

---

## 5. CAP Theorem

- **Theorem Summary:** Under a network partition (`P`), a distributed data store must choose between strong **Consistency (`C`)** (every read sees the most recent write or fails) and high **Availability (`A`)** (every non-failing node responds, possibly stale).
- **Relevance to Mirro (MySQL + Browser Client):**
  - **Implemented (M1–M2):** Single-primary MySQL with ACID transactions operates effectively as a **CA / CP-leaning** store for REST mutations—every collaborator reading `board_objects` or `board_members` queries the authoritative primary immediately after commit, guaranteeing strict RBAC and schema consistency. If the network partition separates Express from MySQL, write/auth calls fail cleanly with `500` rather than serving stale RBAC permissions.
  - **Proposed (M3 Offline-First Canvas):** Introducing client-side `IndexedDB` + `yjs` CRDT shifts canvas editing toward **AP / Eventual Consistency** during offline disconnects (local edits continue and converge deterministically upon reconnect), while keeping **CP** enforcement on MySQL authentication and `board_members` RBAC.

---

## 6. Caching

- **Implemented Today:**
  - **Client-side:** Auth session token and cached user profile reside in `sessionStorage` (`public/js/core/api.js`) to minimize redundant prompts across navigations inside a tab. Express static middleware serves assets from `public/` with standard `ETag`/`Last-Modified` conditional caching.
  - **Server-side / DB Caching:** **None implemented yet**—every `/api/auth/me`, `/api/templates`, `/api/boards/:id/objects`, and `requireAuth` check hits MySQL directly.
- **Proposed Cache-Aside Strategy (Future Optimization):**
  1. Cache active templates (`GET /api/templates`) in memory or Redis with `TTL = 5m` and explicit invalidation on admin updates.
  2. Cache `sessions` lookup (`token_hash → user`) with short `TTL = 60s`, invalidated immediately on `POST /api/auth/logout`.
  3. Cache `board_members` role lookups briefly with invalidation on `POST/DELETE /members` and `POST /share/:token/join`.

---

## 7. Security Design

### 7.1 Implemented Controls
- **Authentication & Password Storage:** Salted `scrypt` (`crypto.randomBytes(16)` + `crypto.scrypt` keylen `64` = 161-char hash) verified via `crypto.timingSafeEqual` (`src/utils/crypto.js`).
- **Session Management:** 256-bit random tokens (`makeToken()`), with **only the SHA-256 hash** stored in `sessions.token_hash` and `BIGINT` expiry timestamps (`7` days).
- **Authorization (RBAC):** Server-side `requireBoardRole(minRole)` middleware enforces `viewer < commenter < editor < owner`. Share links explicitly block `owner` role assignment (`ALLOWED_SHARE_ROLES`).
- **SQL Injection Defense:** 100% parameterized `?` queries via `mysql2` (enforced by automated test `TC_DB_008`).
- **XSS & Open-Redirect Defense:** Client UI renders all user strings with `.textContent` / `.value`; `?next=` redirects only permit relative paths starting with `/` and not `//`.
- **Cross-User Privacy:** Shared board listings mask the owner's private `workspaceName` via `LEFT JOIN workspace_members`; `user_audit_logs` queries strictly filter `WHERE user_id = req.user.id`.
- **Input Clamping & Validation:** Strict allowlists (`ALLOWED_TYPES`, `ALLOWED_FONTS`, `ALLOWED_TEXT_ALIGNS`, `ALLOWED_TEXT_VALIGNS`), hex color verification, coordinate/dimension clamping, and batch size caps (`500`).
- **Environment Protection:** Secrets live in `.env` (`.gitignore`), never in `src/`, and `ENABLE_EVAL_HOOKS` defaults to `false`.

### 7.2 Identified Security Gaps (Proposed Hardening)
- No HTTP rate limiting on `/api/auth/login` or `/api/auth/register`.
- No `helmet` security headers (`CSP`, `X-Content-Type-Options`, `Strict-Transport-Security`) or explicit CORS allowlist middleware yet.
- Signup email validation (`src/modules/authentication/auth.validation.js`) checks only `email.includes('@')` rather than a full RFC-style regex.
- Expired rows in `sessions` and `share_links` are rejected on read but not periodically purged via a background cleanup job.

---

## 8. Performance Design

- **Implemented:**
  - **HiDPI Canvas Viewport Culling (`public/js/board/renderer.js`):** Skips drawing off-screen objects outside the visible world bounds, keeping frame rates smooth with 2,000+ objects.
  - **Composite DB Indexes:** `idx_activity_board_time (board_id, created_at)` and `idx_audit_user_time (user_id, created_at)`.
  - **Single Transaction Batching:** Multi-object moves, frame mirrors, and layer reorders send one `POST /objects/batch` call instead of `N` HTTP round-trips.
  - **Log Query Caps:** `parseLogLimit` caps `/logs` and `/audit-logs` at `1..200` rows (default `50`).
- **Proposed:** Enable `compression` middleware (`gzip`/`brotli`) when traffic outgrows reverse-proxy compression, paginate `GET /objects` or stream M3 `Y.Doc` binary updates, and debounce rapid slider updates.

---

## 9. Reliability and Fault Tolerance

- **Error Handling & Transactions:** Multi-step mutations (`createBoardWithObjects`, `deleteWorkspaceAndMoveBoards`, `batchMutateBoardObjects`, `createEvalSession`) execute inside MySQL `BEGIN ... COMMIT` blocks with automatic `ROLLBACK` on exception and guaranteed `conn.release()` in `finally`.
- **Health Checks:** `GET /api/health` exposes server liveness (`{ ok: true, evalHooksEnabled }`).
- **Schema Consistency:** All 11 tables and M2 object columns are defined cleanly in `sql/schema.sql` with `CREATE TABLE IF NOT EXISTS`.
- **Proposed Enhancements:** Add HTTP `SIGTERM`/`SIGINT` graceful shutdown (`server.close()` + `pool.end()`), client exponential-backoff retry for transient network errors, and automated daily `mysqldump` backups in production.

---

## 10. Additional Architecture & Distributed Systems Concepts

| Concept | Meaning & Importance | Relevance to Mirro | Status |
| --- | --- | --- | --- |
| **Modular Monolith** | Single deployable process internally divided into strict domain modules (`src/modules/*`). | Ideal for Mirro's 256 MB RAM constraint without microservice network/deployment tax. | **Implemented** |
| **Monolithic vs Microservices** | Legacy monoliths couple everything in one file; microservices split each domain across separate network processes. | Mirro migrated away from a monolithic `server/server.js` into a modular monolith; microservices would hurt latency and RAM here. | **Architectural Choice** |
| **Event-Driven & Message Queues** | Producers emit async events (`Kafka`/`RabbitMQ`) for decoupled workers. | Relevant in M6 for async AI board summarization/clustering without blocking canvas API responses. | **Proposed (M6)** |
| **Idempotency** | Repeating an operation produces the same final state without duplicate side effects. | `PATCH` updates and `sql/schema.sql` (`INSERT IGNORE`, `CREATE TABLE IF NOT EXISTS`) are idempotent; `POST /objects` currently creates new IDs unless client supplies dedup keys. | **Partial** |
| **ACID Transactions** | Atomicity, Consistency, Isolation, Durability for multi-statement DB writes. | Protects board creation from templates, workspace deletion board migration, and batch object mutations. | **Implemented** |
| **Observability (Logs, Metrics, Tracing)** | Structured logs, latency/error metrics, and request correlation IDs. | Mirro has domain audit logs (`activity_logs`, `user_audit_logs`) and `console.error`; structured JSON logs + request IDs + Prometheus metrics are recommended for production. | **Partial / Proposed** |
