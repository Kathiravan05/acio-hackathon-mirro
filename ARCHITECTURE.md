# Mirro — Architecture Summary

Mirro is structured as a **feature-based modular monolith** running on **Node.js 22 (Express 5 ESM)** with an attached **`ws` WebSocket gateway**, **Yjs CRDT** rooms, **MySQL 8+ / MariaDB** persistence, optional **Redis Pub/Sub** relay, and a **Gemini Interactions API** async worker.

For full component diagrams and source-level references, see [docs/02-SYSTEM-ARCHITECTURE.md](./docs/02-SYSTEM-ARCHITECTURE.md) and [docs/16-SEQUENCE-DIAGRAMS.md](./docs/16-SEQUENCE-DIAGRAMS.md).

---

## System Topology

```mermaid
flowchart TD
    Client[Browser HTML5 Canvas 2D and Bundled Yjs]
    App[Express 5 App src/app.js]
    Auth[Auth and RBAC Middleware]
    REST[13 REST Feature Routers]
    GW[WebSocket Gateway Board and Notifications]
    Rooms[Yjs Room Manager realtime.rooms.js]
    Pres[Presence Overlay realtime.presence.js]
    AI[AI Facilitator Worker src/modules/ai]
    Redis[Optional Redis Pub/Sub realtime.redis.js]
    DB[(MySQL 8 or MariaDB 17 Tables)]
    Gemini[Gemini Interactions API]

    Client -->|HTTP Bearer Token| App
    Client -->|WS Upgrade| GW
    App --> Auth
    Auth --> REST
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

---

## Core Services & Responsibilities

| Layer | Key Files | Responsibility |
| --- | --- | --- |
| **Frontend Hub & Canvas** | `public/*.html`, `public/js/pages/dashboard.js`, `public/js/board/*` | Dashboard (`My Boards` / `Templates`), HiDPI viewport-culled Canvas 2D, 7 shapes, pan/zoom/layers, PNG/SVG/PDF export |
| **Client Realtime** | `public/js/board/realtime-sync.js`, `public/js/vendor/yjs.min.js` | Local `Y.Doc`, `Y.UndoManager`, `localStorage` offline patch queue, reconnect replay |
| **HTTP API Layer** | `src/app.js`, `src/middleware/auth.middleware.js` | 6 HTML routes, **13 Express feature routers** (`health`, `auth`, `workspaces`, `templates`, `boards`, `objects`, `sharing`, `logs`, `history`, `comments`, `notifications`, `eval`, `ai`) |
| **Realtime Gateway** | `src/modules/realtime/realtime.gateway.js`, `realtime.rooms.js`, `realtime.presence.js`, `realtime.redis.js` | `/ws/boards/:boardId` & `/ws/notifications`, lazy Yjs rooms, live cursors/selections, optional multi-instance Redis relay |
| **Persistence & History** | `src/database/pool.js`, `src/modules/realtime/realtime.sync.js`, `src/modules/history/*` | Single-flight `flushRoom`, `board_updates` delta log, snapshot compaction (`40` updates / `512 KB`), gzipped `board_versions`, live restore |
| **AI Facilitator** | `src/modules/ai/*`, `public/js/components/ai-facilitator.js` | Async bounded queue for Cluster, Diagram, Summary, Critique, Voice; pre-AI restore points; shared inverse-op Undo/Redo |

---

## Data & Sync Flows

1. **Collaborative Edits:** Browsers mutate their local `Y.Doc` immediately, send binary Yjs deltas over WebSocket (`yjs:update`), and receive `yjs:ack` plus peer broadcasts.
2. **REST-to-CRDT Bridge:** Eval and REST mutations (`POST`/`PATCH` `/api/boards/:boardId/objects`) execute `applyRestMutation` so connected browsers receive updates live through the same Yjs room.
3. **Offline Recovery:** Disconnected clients persist dirty field patches in `localStorage`. On reconnect they wait for the server's `yjs:sync`, replay patches onto the synced `Y.Doc`, and clear local storage upon `yjs:ack`.
4. **Durability & Scale:** Rooms flush debounced updates via a single-flight `flushPromise` loop into `board_updates` and `board_objects`, compact into `board_snapshots` at `40` updates or `512 KB`, and keep cold load around `1,071.5 ms` at 2,000 objects on live remote MySQL.
5. **Global AI Undo:** Each applied AI mutation records inverse field/object operations and a pre-AI version snapshot in MySQL so any editor can undo/redo an AI job across all connected clients without overwriting unrelated peer text edits.

---

## Database Summary

`sql/schema.sql` defines **17 tables** in MySQL 8+ / MariaDB (`users`, `sessions`, `workspaces`, `workspace_members`, `boards`, `board_members`, `board_objects`, `templates`, `share_links`, `activity_logs`, `user_audit_logs`, `board_snapshots`, `board_updates`, `board_versions`, `board_comments`, `notifications`, `ai_jobs`). Most newer timestamps store Unix epoch milliseconds (`BIGINT`).

---

## Further Reading

- [docs/02-SYSTEM-ARCHITECTURE.md](./docs/02-SYSTEM-ARCHITECTURE.md) — Detailed diagrams per subsystem
- [docs/04-DATABASE-DOCUMENTATION.md](./docs/04-DATABASE-DOCUMENTATION.md) — Complete 17-table dictionary & ERD
- [docs/07-REALTIME-CRDT-DOCUMENTATION.md](./docs/07-REALTIME-CRDT-DOCUMENTATION.md) — Yjs schema, WS messages, offline replay & Redis
- [docs/08-PERSISTENCE-AND-HISTORY.md](./docs/08-PERSISTENCE-AND-HISTORY.md) — Compaction, recovery & 2,000-object benchmarks
- [docs/10-API-DOCUMENTATION.md](./docs/10-API-DOCUMENTATION.md) — REST, WS & Eval API contracts
- [docs/16-SEQUENCE-DIAGRAMS.md](./docs/16-SEQUENCE-DIAGRAMS.md) — All 31 UML sequence diagrams
