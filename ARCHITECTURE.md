# Mirro — Architecture

Mirro is a **feature-based modular monolith** running on **Node.js 22 (Express 5 ESM)** with an attached **`ws` WebSocket gateway**, **Yjs CRDT** rooms, **MySQL 8+ / MariaDB** persistence, optional **Redis Pub/Sub** relay, and a **Gemini Interactions API** async worker.

For deeper subsystem docs and all 31 UML sequence diagrams, see [docs/02-SYSTEM-ARCHITECTURE.md](./docs/02-SYSTEM-ARCHITECTURE.md) and [docs/16-SEQUENCE-DIAGRAMS.md](./docs/16-SEQUENCE-DIAGRAMS.md).

---

## 1. Architecture Diagram

```mermaid
flowchart TD
    Client[Browser HTML5 Canvas 2D and Bundled Yjs]
    App[Express 5 App and Auth Middleware]
    REST[13 REST Feature Routers]
    GW[WebSocket Gateway Board and Notifications]
    Rooms[Yjs Room Manager]
    Pres[Presence Overlay]
    AI[AI Facilitator Worker Queue]
    Redis[Optional Redis Pub/Sub Relay]
    DB[(MySQL 8 or MariaDB 17 Tables)]
    Gemini[Gemini Interactions API]

    Client -->|HTTP Bearer Token| App
    Client -->|WS Upgrade| GW
    App --> REST
    REST -->|Queries and Writes| DB
    REST -->|applyRestMutation| Rooms
    REST -->|Enqueue Async Job| AI
    GW --> Rooms
    GW --> Pres
    GW <--> Redis
    Rooms -->|Single-Flight Flush and Compaction| DB
    AI --> Gemini
    AI -->|applyAiMutation and Pre-AI Snapshot| Rooms
    AI -->|Job Metrics| DB
```

### Core Layers & Key Files

| Layer | Key Files | Responsibility |
| --- | --- | --- |
| **Frontend Hub & Canvas** | `public/*.html`, `public/js/pages/dashboard.js`, `public/js/board/*` | Dashboard (`My Boards` / `Templates`), HiDPI viewport-culled Canvas 2D, 7 shapes, pan/zoom/layers, PNG/SVG/PDF export |
| **Client Realtime** | `public/js/board/realtime-sync.js`, `public/js/vendor/yjs.min.js` | Local `Y.Doc`, `Y.UndoManager`, `localStorage` offline patch queue, reconnect replay |
| **HTTP API Layer** | `src/app.js`, `src/middleware/auth.middleware.js` | 6 HTML routes and **13 Express feature routers** (`health`, `auth`, `workspaces`, `templates`, `boards`, `objects`, `sharing`, `logs`, `history`, `comments`, `notifications`, `eval`, `ai`) |
| **Realtime Gateway** | `src/modules/realtime/realtime.gateway.js`, `realtime.rooms.js`, `realtime.presence.js`, `realtime.redis.js` | `/ws/boards/:boardId` & `/ws/notifications`, lazy Yjs rooms, live cursors/selections, optional multi-instance Redis relay |
| **Persistence & History** | `src/database/pool.js`, `src/modules/realtime/realtime.sync.js`, `src/modules/history/*` | Single-flight `flushRoom`, `board_updates` delta log, snapshot compaction (`40` updates / `512 KB`), gzipped `board_versions`, live restore |
| **AI Facilitator** | `src/modules/ai/*`, `public/js/components/ai-facilitator.js` | Async bounded queue for Cluster, Diagram, Summary, Critique, Voice; pre-AI restore points; shared inverse-op Undo/Redo |

---

## 2. Data Model

### Relational Schema (17 MySQL Tables in `sql/schema.sql`)

```mermaid
erDiagram
    users ||--o{ sessions : has
    users ||--o{ workspaces : owns
    workspaces ||--o{ workspace_members : contains
    users ||--o{ workspace_members : joins
    workspaces ||--o{ boards : groups
    users ||--o{ boards : owns
    boards ||--o{ board_members : shares
    users ||--o{ board_members : accesses
    boards ||--o{ board_objects : stores
    boards ||--o| board_snapshots : snapshots
    boards ||--o{ board_updates : logs
    boards ||--o{ board_versions : versions
    boards ||--o{ share_links : exposes
    boards ||--o{ board_comments : hosts
    board_objects ||--o{ board_comments : anchors
    board_comments ||--o{ board_comments : replies
    users ||--o{ notifications : receives
    boards ||--o{ activity_logs : records
    users ||--o{ user_audit_logs : audits
    boards ||--o{ ai_jobs : runs
```

> `templates` is a standalone lookup table seeded with 4 starter boards (`sprint-retro`, `user-journey`, `system-design`, `brainstorm-ai`).

| Group | Tables | Purpose |
| --- | --- | --- |
| **Identity & Access** | `users`, `sessions`, `workspaces`, `workspace_members`, `board_members`, `share_links` | Salted `scrypt` users, SHA-256 hashed Bearer tokens, workspace grouping, per-board RBAC (`owner > editor > commenter > viewer`), expiring share links |
| **Boards & Canvas** | `boards`, `board_objects`, `templates` | Board metadata (`bg_color`), normalized object mirror (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, `connector`, `frame`), starter templates |
| **CRDT & History** | `board_snapshots`, `board_updates`, `board_versions` | Compacted Yjs baseline snapshot, incremental binary delta log, gzipped named/auto restore points |
| **Collaboration** | `board_comments`, `notifications` | Threaded comments (nullable `object_id` with `ON DELETE SET NULL`), `@mention`/reply notifications |
| **AI & Auditing** | `ai_jobs`, `activity_logs`, `user_audit_logs` | Async AI job status/tokens/latency/inverse undo payloads, shared board feed, private user audit log |

### In-Memory CRDT Model (Yjs `Y.Doc` per Active Board)

- **`Y.Map('objects')`**: maps `objectId -> Y.Map` storing sparse object properties (`id`, `type`, `x`, `y`, `w`, `h`, `text`, colors, rotation, `zIndex`, `parentId`, connector endpoints). Field-level nesting lets User A move an object while User B edits its text without either overwriting the other.
- **`Y.Map('meta')`**: stores board-level shared fields such as `bgColor`.
- **Sync & Durability**: Local edits update `Y.Doc` immediately, broadcast binary deltas over WebSocket (`yjs:update`), and flush via a single-flight `flushPromise` loop into `board_updates` and `board_objects`. Snapshots compact at `40` updates or `512 KB`.

See [docs/04-DATABASE-DOCUMENTATION.md](./docs/04-DATABASE-DOCUMENTATION.md) for full column definitions and indexes, and [docs/07-REALTIME-CRDT-DOCUMENTATION.md](./docs/07-REALTIME-CRDT-DOCUMENTATION.md) for the wire protocol.

---

## 3. Key Trade-offs

| Decision | Benefit | Trade-off |
| --- | --- | --- |
| **Yjs CRDT vs server-authoritative REST** | Conflict-free simultaneous editing and clean offline reconnect merges with zero lost edits | Requires binary delta storage, snapshot compaction, and a `localStorage` patch-replay flow |
| **Modular monolith (`server.js` + `ws`) vs microservices** | Simple deployment, zero IPC overhead, fits 160–256 MB RAM shared hosting | Scales vertically first; multi-instance fan-out requires enabling optional `REDIS_URL` Pub/Sub |
| **Dual persistence (`board_updates`/`board_snapshots` + `board_objects` mirror)** | Fast cold loads (`1,071.5 ms` at 2,000 objects), exact CRDT history, plus plain SQL queries and foreign keys for comments/REST | Every flush must keep both the binary CRDT state and normalized SQL rows in sync |
| **Vanilla JS Canvas 2D vs DOM/SVG or framework libraries** | Zero build step, tiny client payload, smooth viewport-culled 2,000-object rendering | Manual hit-testing, inline text editor overlays, rotation math, and redraw scheduling |
| **Inverse-op global AI Undo + pre-AI snapshot vs full rollback only** | Any editor can undo/redo an AI run globally without wiping unrelated peer edits made afterward | Adds inverse-operation tracking and per-job state management in `ai_jobs` and `realtime.rooms.js` |
| **In-memory presence & AI worker queue** | Low-latency cursor relays and no mandatory external queue broker | Active cursors are ephemeral and in-flight AI jobs do not survive an abrupt server restart |
| **Small DB pool (`connectionLimit: 5`) + heap cap (`160–256 MB`)** | Prevents connection exhaustion and OOM kills on constrained hosts | Lower peak concurrent SQL throughput; large bursts of concurrent rooms/voice uploads need more RAM |
| **Epoch ms `BIGINT` timestamps on newer tables vs `TIMESTAMP` on older tables** | Timezone-safe integer comparisons between Node.js and MySQL | Minor schema convention split between early M1 tables and later M3–M6 tables |

---

## Further Reading

- [docs/04-DATABASE-DOCUMENTATION.md](./docs/04-DATABASE-DOCUMENTATION.md) — Full 17-table dictionary & ERD
- [docs/07-REALTIME-CRDT-DOCUMENTATION.md](./docs/07-REALTIME-CRDT-DOCUMENTATION.md) — Yjs schema, WS messages, offline replay & Redis
- [docs/08-PERSISTENCE-AND-HISTORY.md](./docs/08-PERSISTENCE-AND-HISTORY.md) — Compaction, recovery & 2,000-object benchmarks
- [docs/10-API-DOCUMENTATION.md](./docs/10-API-DOCUMENTATION.md) — REST, WS & Eval API contracts
- [docs/14-KNOWN-LIMITATIONS.md](./docs/14-KNOWN-LIMITATIONS.md) — Known constraints & planned improvements
