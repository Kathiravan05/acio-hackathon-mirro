# Mirro — Software Architecture Documentation

This document describes the modular software architecture of **Mirro** (`acio-hackathon-mirro`) at **Milestones M1 & M2 Complete**.

---

## 1. Architecture Overview

| Dimension | Implemented Choice | Rationale |
| --- | --- | --- |
| **Application Architecture** | Modular Monolith (single Express 5 process serving both static HTML/CSS/JS pages and REST `/api/*` endpoints) | Keeps memory footprint within 160–256 MB RAM on low-cost hosts with zero CORS or SSR overhead. |
| **Architectural Style** | Feature-based Layered Architecture (`routes → controller → service → model → MySQL pool`) + client-side MVC-style modular canvas engine | Enforces strict separation between HTTP transport, validation, business logic, SQL persistence, and Canvas rendering. |
| **Frontend Architecture** | Plain HTML5 + modular CSS3 + Vanilla ES5/ES6 classic browser scripts (`core/`, `components/`, `pages/`, `board/`) | Zero bundler/framework overhead; `sessionStorage` Bearer auth enables multi-tab multi-user testing; HiDPI Canvas 2D with viewport culling scales smoothly to 2,000+ objects. |
| **Backend Architecture** | Node.js 22 ESM (`"type": "module"`), Express 5.1, `server.js` entrypoint → `src/app.js` → 9 domain modules under `src/modules/` | Eliminates monolithic route files; pure utils (`crypto`, `validation`, `board-geometry`, `format`) carry zero DB dependencies for fast unit testing. |
| **Database Architecture** | MySQL 8+ / MariaDB 10.6+ via `mysql2/promise` pool (`connectionLimit: 5`, `utf8mb4`), 11 normalized relational tables + transactional batch mutations | Enforces referential integrity via foreign keys and ACID transactions while bounding connection memory usage. |
| **External Integrations** | None currently (zero third-party APIs or external auth providers). M3 (`ws` + `yjs`) and M6 (async AI facilitator) are planned future milestones. | Avoids external runtime dependencies in M1–M2. |

---

## 2. Architecture Diagrams (One Diagram Per Page)

Each architecture diagram lives on its own lightweight page so GitHub renders every diagram reliably without overloading iframes:

| Diagram | Focus | Page |
| --- | --- | --- |
| **2.1 Overall System Architecture** | Browser client (`public/`), Express 5 monolith (`server.js` + `src/`), and MySQL 8/MariaDB | [View Diagram](./diagrams/overall-system-architecture.md) |
| **2.2 Component Architecture** | Mapping from HTML pages, shared helpers, and 9 canvas modules to 9 backend modules | [View Diagram](./diagrams/component-architecture.md) |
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

---

## 4. Milestone Roadmap

- **M1 — Workspaces, Auth, Roles & Sharing (Complete):** Salted `scrypt` + SHA-256 sessions, safe `?next=` redirects, workspaces CRUD, dynamic MySQL templates, per-board RBAC, Access Denied guard, Share modal & expiring `/share/:token` links, `activity_logs` + private `user_audit_logs`, env-gated eval hook.
- **M2 — Canvas 2D, 7 Object Types & Styling (Complete):** Viewport-culled HiDPI Canvas, pan/zoom, 7 object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), multi-select, move/resize/rotate/endpoint handles, colors & board backgrounds, 5 fonts with bold/italic/alignment, atomic frame+children mirroring, persistent `z_index` layering + hidden-object picker, transactional batch mutations, 50-step Undo/Redo.
- **M3–M6 (Planned):** M3 Realtime `ws` + `yjs` CRDT sync & presence; M4 Snapshots & version history; M5 Threaded comments & `@mentions`; M6 Async AI facilitator & PNG/SVG/PDF exports.
