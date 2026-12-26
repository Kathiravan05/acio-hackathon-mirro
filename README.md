# Mirro — Collaborative Whiteboard

A lightweight, production-minded collaborative whiteboard built with **HTML5 + CSS3 + Vanilla JS (HiDPI Canvas 2D)**, **Node.js 22 (Express 5 ESM)**, and **MySQL 8+ / MariaDB**, engineered for low-RAM environments (**2 GB locally**, **160–256 MB cloud hosting**).

---

## Key Features (Milestones M1–M4 Complete)

- **Auth & Sessions:** Salted `scrypt` passwords, SHA-256 hashed 256-bit Bearer tokens, safe `?next=` redirects, and anti-flash page guards.
- **Workspaces & Boards Hub:** Auto-provisioned `Personal` workspace, workspace CRUD with safe board fallback on delete, private workspace name masking, dynamic MySQL templates (`is_active`), one-click blank board creation (`Untitled - <date time>`), search, and **Shared with me** filter.
- **Per-Board RBAC & Sharing:** `owner > editor > commenter > viewer` server-side enforcement, collaborator invites by email, expiring `/share/:token` links, `Shared by` attribution, and a generic Access Denied board view.
- **Canvas 2D Engine (M2):** Viewport-culled HiDPI Canvas supporting **7 object types** (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), pan/zoom, marquee multi-select, move/resize/rotate/endpoint drag, colors & board canvas backgrounds, 5 fonts with bold/italic/alignment, atomic frame+children mirroring, persistent `z_index` layers with hidden-object picker, transactional batch updates, and 50-step Undo/Redo.
- **Realtime Collaboration & Presence (M3):** Authenticated `/ws/boards/:boardId` WebSocket gateway with server-side RBAC, lazy per-board **Yjs CRDT** rooms with debounced transactional MySQL flush and activity logging, REST-to-Yjs live propagation, self-hosted browser Yjs bundle (`public/js/vendor/yjs.min.js`) with **`localStorage`-persisted offline queue** (`mirro_offline_queue:<boardId>`) & reconnect merge (`4003` revocation clears queue), per-user isolated `Y.UndoManager`, deduplicated collaborator avatars, live selections & `32ms` drag/resize previews, and `35ms` throttled remote cursors with names.
- **Persistence, Snapshots & Version History (M4):** Incremental Yjs delta log (`board_updates`), compacted snapshots (`board_snapshots`) with automatic compaction (40 updates or 512 KB), saved restore points (`board_versions`, capped at 30/board) with reversible safety backup and live WebSocket room restore, **History** slide-over drawer (`GET/POST /api/boards/:boardId/versions`, `restore`, `compact`), and 2,000-object scale tuning (`429ms` snapshot load, pan-time occlusion guard).
- **Auditability:** Shared per-board activity feed (`activity_logs`), private per-user audit history (`user_audit_logs`), and an env-gated eval hook (`POST /api/eval/session`).
- **Roadmap:** M5 (Comments & `@mentions`), M6 (Async AI Facilitator & exports).

---

## Technology Stack

- **Frontend:** Plain HTML5, modular CSS3, Vanilla JavaScript (HiDPI Canvas 2D, `sessionStorage` auth, bundled Yjs CRDT)
- **Backend:** Node.js 22 (`"type": "module"`), Express 5.1 (`dotenv`, `express`, `mysql2`, `ws`, `yjs`)
- **Database:** MySQL 8+ / MariaDB 10.6+ (14 normalized tables defined in `sql/schema.sql`)
- **Testing:** Built-in `node --test`, `node:vm`, `module.registerHooks`, and `--experimental-test-coverage`

---

## Architecture Overview

Mirro runs as a **feature-based modular monolith** from root `server.js`:
- `src/app.js` wires JSON parsing, static `public/` assets, 6 clean HTML routes, 10 feature routers (`src/modules/*`), and centralized error handling.
- Each feature domain separates **routes → controllers → validation → services → models**, backed by pure zero-DB utilities (`src/utils/`) and shared RBAC middleware (`src/middleware/auth.middleware.js`).
- The whiteboard UI under `public/js/` is split into shared `core/`, `components/`, `pages/`, `vendor/`, and **11 focused `board/` modules**.

---

## Folder Structure

```text
acio-hackathon-mirro/
├── server.js                      # Application entrypoint (Express + MySQL connection check)
├── package.json
├── .env.example
├── README.md
├── sql/
│   └── schema.sql                 # 14 MySQL tables + 3 starter templates
├── src/
│   ├── app.js                     # Express assembly (HTML routes, API routers, error middleware)
│   ├── config/env.js              # Centralized process.env settings & pool defaults
│   ├── constants/                 # Allowed types, fonts, alignments, RBAC ranks, default styles
│   ├── database/                  # mysql2 connection pool (connectionLimit: 5)
│   ├── middleware/                # asyncHandler, requireAuth, requireBoardRole, errorMiddleware
│   ├── utils/                     # Pure crypto, validation, geometry/mirror/layer math, formatting, logger
│   └── modules/                   # health, authentication, workspaces, templates, boards, objects, sharing, logs, history, eval, realtime
├── public/
│   ├── *.html                     # login, signup, dashboard, board, share
│   ├── css/                       # base/, pages/, board/
│   └── js/                        # core/, components/ (share, logs, history, confirm), pages/, vendor/ (yjs.min.js), board/ (11 Canvas & sync/presence modules)
├── tests/
│   ├── setup/test-setup.js        # Mock req/res, pool loader hook, node:vm browser loader
│   ├── unit/                      # auth, validation, business-logic, client-modules, realtime-*, services, canvas-modules, history-m4
│   ├── integration/               # schema, pool, eval gate & SQLi audits
│   ├── reports/                   # Auto-generated plain-English HTML & Markdown test reports
│   ├── run-all.mjs                # Unified 4-set runner + coverage + report generator
│   ├── json-reporter.mjs          # Structured NDJSON test event reporter
│   ├── unit.test.js               # Quick 21-test helper smoke suite
│   ├── api-rbac.test.js           # Live HTTP + MySQL + 4-role RBAC suite
│   └── QA_TEST_PLAN.md            # Test case matrix & QA report
└── docs/                          # Technical documentation & 1-diagram-per-page Mermaid pages (diagrams/)
```

---

## Quick Start & Testing

```bash
npm install
cp .env.example .env              # Configure DB_HOST, DB_USER, DB_PASSWORD, DB_NAME
mysql -u root -p mirro < sql/schema.sql
npm start                         # Starts http://localhost:3000 (256 MB heap cap)
```

Run all automated tests (all 4 test sets + code coverage) in **one command**:

```bash
npm test
```

This runs all offline checks, prints a plain-English terminal summary, and saves readable reports to **`tests/reports/test-report.html`** and **`tests/reports/test-report.md`**.

*(Optional: to include live MySQL/API checks inside `npm test`, set `ENABLE_EVAL_HOOKS=true` in `.env`, run `npm start` in Terminal 1, and run `npm test` in Terminal 2; otherwise live checks are safely marked `Skipped`.)*

---

## Technical Documentation

| Document | Description |
| --- | --- |
| [Project Setup Guide](./docs/01-project-setup/setup-guide.md) | Prerequisites, `.env` variables, MySQL import, running & troubleshooting |
| [Software Architecture](./docs/02-architecture/architecture.md) | Layered architecture overview & 6 standalone diagram pages (`diagrams/`) |
| [System Design](./docs/03-system-design/system-design.md) | HLD, LLD, scalability, rate limiting, CAP theorem, caching, security & diagram pages |
| [Database Design](./docs/04-database-design/database-design.md) | 14-table Data Dictionary, constraints, indexes & standalone ERD page (`diagrams/erd.md`) |
| [API Reference](./docs/05-api-documentation/api-reference.md) | Every HTML & REST route with auth roles, validation, payloads & status codes |
| [UML & Workflows](./docs/06-workflows/workflows.md) | Directory of 21 standalone UML & M1–M4 sequence/flow diagram pages |
| [Testing Strategy](./docs/07-testing/testing-strategy.md) | Test pyramid, mocking design, naming standards & QA metrics |
| [Unit Testing Guide](./docs/07-testing/unit-testing-guide.md) | How to run `npm test`, read HTML/Markdown reports & write unit tests |
| [QA Test Plan](./tests/QA_TEST_PLAN.md) | QA matrix, defect log & sign-off (**147 total checks:** 138 offline + 9 live API groups) |
