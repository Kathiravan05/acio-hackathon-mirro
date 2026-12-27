# Mirro — Software Architecture Documentation

This document describes the modular software architecture of **Mirro** (`acio-hackathon-mirro`) at **Milestones M1–M5 Complete**.

---

## 1. Architecture Overview

| Dimension | Implemented Choice | Rationale |
| --- | --- | --- |
| **Application Architecture** | Modular Monolith (single Express 5 process serving both static HTML/CSS/JS pages and REST `/api/*` endpoints) | Keeps memory footprint within 160–256 MB RAM on low-cost hosts with zero CORS or SSR overhead. |
| **Architectural Style** | Feature-based Layered Architecture (`routes → controller → service → model → MySQL pool`) + client-side MVC-style modular canvas engine | Enforces strict separation between HTTP transport, validation, business logic, SQL persistence, and Canvas rendering. |
| **Frontend Architecture** | Plain HTML5 + modular CSS3 + Vanilla ES5/ES6 classic browser scripts (`core/`, `components/`, `pages/`, `board/`, plus self-hosted `vendor/yjs.min.js`) | Zero bundler/framework overhead; `sessionStorage` Bearer auth enables multi-tab multi-user testing; HiDPI Canvas 2D with viewport culling and pan occlusion guard scales smoothly to 2,000+ objects. |
| **Backend Architecture** | Node.js 22 ESM (`"type": "module"`), Express 5.1, `server.js` entrypoint → `src/app.js` → 13 domain modules under `src/modules/` (incl. `history`, `comments`, `notifications`, and `realtime` WebSocket + CRDT) | Eliminates monolithic route files; pure utils (`crypto`, `validation`, `board-geometry`, `format`) carry zero DB dependencies for fast unit testing. |
| **Database Architecture** | MySQL 8+ / MariaDB 10.6+ via `mysql2/promise` pool (`connectionLimit: 5`, `utf8mb4`), 16 normalized relational & CRDT snapshot tables + transactional batch mutations | Enforces referential integrity via foreign keys and ACID transactions while bounding connection memory usage. |
| **Realtime, Persistence & External Integrations** | Same-port `ws` WebSocket gateway + `yjs` CRDT rooms + incremental deltas/compacted snapshots/version restore (`history/`), live threaded comments & `@mentions` (`comments/`), recipient-scoped bell alerts (`notifications/`), and ephemeral in-memory presence registry (zero third-party SaaS APIs). M6 (async AI facilitator) is planned. | Enables multi-user conflict-free sync, fast snapshot hydration (`429ms` @ 2,000 objs), reversible version history, live object-pinned discussions, and instant invite/`@mention` alerts with low RAM overhead. |

---

## 2. Architecture Diagrams (One Diagram Per Page)

Each architecture diagram lives on its own lightweight page so GitHub renders every diagram reliably without overloading iframes:

| Diagram | Focus | Page |
| --- | --- | --- |
| **2.1 Overall System Architecture** | Browser client (`public/`), Express 5 monolith (`server.js` + `src/`), and MySQL 8/MariaDB | [View Diagram](./diagrams/overall-system-architecture.md) |
| **2.2 Component Architecture** | Mapping from HTML pages, shared helpers (`history.js`, `comments.js`, `notifications.js`), `vendor/yjs.min.js`, and 11 canvas modules to 13 backend modules | [View Diagram](./diagrams/component-architecture.md) |
| **2.3 Frontend Architecture** | Sequential classic `<script>` initialization on `public/board.html` without a bundler | [View Diagram](./diagrams/frontend-architecture.md) |
| **2.4 Backend Architecture** | Feature module boundaries (`routes → controller → validation → service → model → pool`) | [View Diagram](./diagrams/backend-architecture.md) |
| **2.5 Module Dependency** | Import graph from `server.js` through middleware, utilities, constants, and `pool.js` | [View Diagram](./diagrams/module-dependency.md) |
| **2.6 Deployment Architecture** | Low-memory Node 22 process (`--max-old-space-size=160`) behind reverse proxy + MySQL | [View Diagram](./diagrams/deployment-architecture.md) |

---

## 3. Key Design Decisions & Trade-offs

| Decision | Why | Trade-off |
| --- | --- | --- |
| **Express clean routes** | Single process serves static HTML without `.html` extensions, saving RAM on 256 MB hosts | Explicit page route wiring in `src/app.js` |
| **`sessionStorage` + anti-flash guard** | Allows testing multiple users/roles simultaneously across separate browser tabs | Closing a tab clears that tab's session |
| **Privacy guard on `workspaceName`** | `LEFT JOIN workspace_members` hides an owner's private workspace name on shared boards | Shared boards show `Shared by <name>` instead of the owner's workspace |
| **Safe workspace deletion** | Reassigns owned boards to a fallback workspace inside a transaction | Cannot delete a user's last remaining workspace |
| **`BIGINT` ms timestamps** | Avoids Node/MySQL timezone drift on `expires_at` and log timestamps | Requires epoch conversion when inspecting raw SQL rows |
| **Separate `activity_logs` & `user_audit_logs`** | Collaborators see board history without exposing private login/audit events | Two lightweight indexed tables instead of one |
| **`ON DELETE SET NULL` on `user_audit_logs.board_id`** | Deleted boards remain visible in a user's private audit history | `boardName` becomes `null` after deletion (`details` retains the name) |
| **`parseJsonArray()` helper** | MariaDB returns `JSON` columns as strings while MySQL 8 may return parsed arrays | Minor normalization overhead on template read |
| **Pool `connectionLimit: 5`** | Keeps DB memory usage low on free/low-RAM tiers | Raise if traffic outgrows single-instance concurrency |
| **Self-hosted `vendor/yjs.min.js`** | Ships browser Yjs CRDT (`91.9 KB` IIFE) locally with zero runtime CDN dependency or frontend build step | Re-bundle with `esbuild` when upgrading the `yjs` package |
| **Ephemeral in-memory presence** | Tracks cursors, active tools, and avatars per `connectionId` without DB writes or exposing emails/tokens | Resets on server restart |
| **Debounced MySQL flush (`180ms`) & idle eviction (`15s`)** | Batches rapid CRDT deltas into transactional `ON DUPLICATE KEY` flushes and reclaims empty `Y.Doc` rooms | Small write-behind window before DB commit (flushed on room drain and `SIGINT`/`SIGTERM`) |
| **Per-user `Y.UndoManager` local-origin isolation** | Ensures `Ctrl+Z` / `Ctrl+Y` reverts only the local user's edits without undoing remote collaborators' strokes | Separate undo stack per browser tab rather than global server history |
| **Compacted snapshots + delta log (`M4`)** | Hydrates rooms from `board_snapshots` + `board_updates` (`seq > snap.seq`) instead of replaying every row; auto-compacts at 40 updates or 512 KB | Falls back safely to normalized `board_objects` if missing or corrupt |
| **Pre-restore safety backup (`M4`)** | Auto-saves a `restore`-typed version before overwriting board state, capped at 30 versions/board | One extra snapshot write per restore for zero-regret rollback |
| **Pan-time occlusion guard (`M4`)** | Skips $O(N^2)$ hidden-object grouping when `objects.length > 250` or actively panning | Keeps 2,000-object panning smooth; badges still appear on smaller static boards |

---

## 4. Milestone Roadmap

- **M1 — Workspaces, Auth, Roles & Sharing (Complete):** Salted `scrypt` + SHA-256 sessions, safe `?next=` redirects, workspaces CRUD, dynamic MySQL templates, per-board RBAC, Access Denied guard, Share modal & expiring `/share/:token` links, `activity_logs` + private `user_audit_logs`, env-gated eval hook.
- **M2 — Canvas 2D, 7 Object Types & Styling (Complete):** Viewport-culled HiDPI Canvas, pan/zoom, 7 object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), multi-select, move/resize/rotate/endpoint handles, colors & board backgrounds, 5 fonts with bold/italic/alignment, atomic frame+children mirroring, persistent `z_index` layering + hidden-object picker, transactional batch mutations, 50-step Undo/Redo.
- **M3 — Real-Time Collaboration, CRDT Sync & Presence (Complete):** Same-port `ws` WebSocket gateway (`/ws/boards/:boardId`) with SHA-256 session & RBAC upgrade auth, lazy `Y.Doc` board rooms seeded from MySQL, server-side CRDT RBAC (incl. owner-only `meta.name` guard) & `sanitizeCrdtObject`, debounced `180ms` transactional flush & `15s` idle room eviction, REST→CRDT broadcast bridge, self-hosted `public/js/vendor/yjs.min.js` browser bundle, offline queue + reconnect flush, local-origin `Y.UndoManager`, and ephemeral live presence avatars & world-space cursors (`realtime.presence.js`, `public/js/board/presence.js`).
- **M4 — Persistence, Snapshots & Version History (Complete):** 3 new tables (`board_snapshots`, `board_updates`, `board_versions`) + `idx_objects_board_z`, `src/modules/history/` (list, save, restore, compact), fast snapshot + delta room hydration (`429ms` @ 2,000 objects), auto-compaction (40 updates or 512 KB), reversible pre-restore backup + in-place `ON DUPLICATE KEY UPDATE` (preserving `board_comments.object_id` for retained objects) + live WebSocket room replace & `comment:reload` broadcast (preserving Yjs vector clocks + `pendingStructs` SQL fallback), safe **History** slide-over drawer (`public/js/components/history.js`), and pan-time occlusion guard (`renderer.js`).
- **M5 — Threaded Comments, `@mentions` & Notifications (Complete):** 2 new tables (`board_comments`, `notifications`), `src/modules/comments/` & `src/modules/notifications/`, object-scoped comment drawer (`This object` tab, default-collapsed replies, hover/click canvas highlight for all 4 roles) opened directly by clicking objects/badges (no left-rail icon), live WS sync (`comment:*` + `comment:reload`), readable `@Name.Handle` + `@all`/`@everyone` broadcast mentions, self-mention blocking (`400`), duplicate-name email disambiguation (`(same name)` + `@email`), pending red `@` badges until reply, and private per-user **Notification Bell** + live Dashboard `boards:changed` updates over `WS /ws/notifications`.
- **M6 (Planned):** Async AI facilitator & PNG/SVG/PDF exports.
