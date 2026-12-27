# Mirro — Collaborative Whiteboard

A lightweight, production-minded collaborative whiteboard built with **HTML5 + CSS3 + Vanilla JS (HiDPI Canvas 2D)**, **Node.js 22 (Express 5 ESM)**, and **MySQL 8+ / MariaDB**, engineered for low-RAM environments (**2 GB locally**, **160–256 MB cloud hosting**).

---

## Key Features (Milestones M1–M5 Complete)

- **Auth & Sessions:** Salted `scrypt` passwords, SHA-256 hashed 256-bit Bearer tokens, safe `?next=` redirects, and anti-flash page guards.
- **Workspaces & Boards Hub:** Auto-provisioned `Personal` workspace, workspace CRUD with safe board fallback on delete, private workspace name masking, dynamic MySQL templates (`is_active`), one-click blank board creation (`Untitled - <date time>`), search, and **Shared with me** filter.
- **Per-Board RBAC & Sharing:** `owner > editor > commenter > viewer` server-side enforcement, collaborator invites by email, expiring `/share/:token` links, `Shared by` attribution, and a generic Access Denied board view.
- **Canvas 2D Engine (M2):** Viewport-culled HiDPI Canvas supporting **7 object types** (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), pan/zoom, marquee multi-select, move/resize/rotate/endpoint drag, colors & board canvas backgrounds, 5 fonts with bold/italic/alignment, atomic frame+children mirroring, persistent `z_index` layers with hidden-object picker, transactional batch updates, and 50-step Undo/Redo.
- **Realtime Collaboration & Presence (M3):** Authenticated `/ws/boards/:boardId` WebSocket gateway with server-side RBAC, lazy per-board **Yjs CRDT** rooms with debounced transactional MySQL flush and activity logging, REST-to-Yjs live propagation, self-hosted browser Yjs bundle (`public/js/vendor/yjs.min.js`) with **`localStorage`-persisted offline queue** (`mirro_offline_queue:<boardId>`) & reconnect merge (`4003` revocation clears queue), per-user isolated `Y.UndoManager`, deduplicated collaborator avatars, live selections & `32ms` drag/resize previews, and `35ms` throttled remote cursors with names.
- **Persistence, Snapshots & Version History (M4):** Incremental Yjs delta log (`board_updates`), compacted snapshots (`board_snapshots`) with automatic compaction (40 updates or 512 KB), saved restore points (`board_versions`, capped at 30/board) with reversible safety backup, in-place object upsert (preserving comment anchors for retained objects), live WebSocket room restore + `comment:reload` broadcast to all tabs, **History** slide-over drawer (`GET/POST /api/boards/:boardId/versions`, `restore`, `compact`), and 2,000-object scale tuning (`429ms` snapshot load, pan-time occlusion guard).
- **Comments, `@mentions` & Notifications (M5):** Threaded object-scoped comments (`This object`, `Open`, `All`, `Resolved` tabs; default-collapsed replies with hover/click canvas highlight across all 4 roles) opened directly by clicking any object or badge (zero extra left-rail icon), synced live via WebSocket across tabs/windows. Supports `@all` / `@everyone` broadcast mentions, blocks self-mentions and non-members (`400`), disambiguates duplicate names by email (`(same name)` + `@email`), shows pending red `@` badges until each tagged user replies, and delivers live **Notification Bell** + **Dashboard** `Shared with me` updates over `WS /ws/notifications` (including deep-links `/board/:id?comment=:cid`).
- **Auditability:** Shared per-board activity feed (`activity_logs`), private per-user audit history (`user_audit_logs`), and an env-gated eval hook (`POST /api/eval/session`).
- **Roadmap:** M6 (Async AI Facilitator & exports).

---

## Technology Stack

- **Frontend:** Plain HTML5, modular CSS3, Vanilla JavaScript (HiDPI Canvas 2D, `sessionStorage` auth, bundled Yjs CRDT)
- **Backend:** Node.js 22 (`"type": "module"`), Express 5.1 (`dotenv`, `express`, `mysql2`, `ws`, `yjs`)
- **Database:** MySQL 8+ / MariaDB 10.6+ (16 normalized tables defined in `sql/schema.sql`)
- **Testing:** Built-in `node --test`, `--experimental-test-coverage`, Playwright E2E (`playwright.config.mjs`), and k6 load testing (`tests/load/mirro-load.js`)

---

## Architecture Overview

Mirro runs as a **feature-based modular monolith** from root `server.js`:
- `src/app.js` wires JSON parsing, static `public/` assets, 6 clean HTML routes, 12 HTTP feature routers + `realtime` WS module (`src/modules/*`, 13 modules total), and centralized error handling.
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
│   └── schema.sql                 # 16 MySQL tables + 3 starter templates
├── src/
│   ├── app.js                     # Express assembly (HTML routes, API routers, error middleware)
│   ├── config/env.js              # Centralized process.env settings & pool defaults
│   ├── constants/                 # Allowed types, fonts, alignments, RBAC ranks, default styles
│   ├── database/                  # mysql2 connection pool (connectionLimit: 5)
│   ├── middleware/                # asyncHandler, requireAuth, requireBoardRole, errorMiddleware
│   ├── utils/                     # Pure crypto, validation, geometry/mirror/layer math, formatting, logger
│   └── modules/                   # health, authentication, workspaces, templates, boards, objects, sharing, logs, history, comments, notifications, eval, realtime
├── public/
│   ├── *.html                     # login, signup, dashboard, board, share
│   ├── css/                       # base/, pages/, board/ (incl. comments-notifications.css)
│   └── js/                        # core/, components/ (share, logs, history, comments, notifications, confirm), pages/, vendor/ (yjs.min.js), board/ (11 Canvas & sync/presence modules)
├── tests/
│   ├── setup/                     # Real-MySQL test DB bootstrap (test-db.js) & browser VM loader
│   ├── integration/               # 20 real-MySQL suites (M1-M5, security/IDOR, eval API, server-restart & 2K benchmark)
│   ├── e2e/                       # 5 Playwright browser E2E specs (M1-M5 + 2K render perf)
│   ├── load/                      # k6 load & 2,000-object benchmark script (mirro-load.js)
│   ├── reports/                   # Auto-generated HTML & Markdown test reports
│   ├── run-all.mjs                # Unified 6-set real-MySQL runner + coverage + report generator
│   ├── json-reporter.mjs          # Structured NDJSON test event reporter
│   └── api-rbac.test.js           # Live HTTP + MySQL + 4-role RBAC suite (11 feature groups)
├── playwright.config.mjs          # Playwright E2E config (auto-detects browser, screenshots/trace on failure)
├── TEST_REPORT.md                 # Comprehensive M1-M5 QA report, mapping & execution status
└── docs/                          # Technical documentation & compact Mermaid diagram pages (diagrams/)
```

---

## Quick Start & Testing

```bash
npm install
cp .env.example .env              # Configure DB_HOST, DB_USER, DB_PASSWORD, DB_NAME
mysql -u root -p mirro < sql/schema.sql
npm start                         # Starts http://localhost:3000 (256 MB heap cap)
```

### Configure Test Environment (`.env.test`)

Update **`.env.test`** (copied from `.env.test.example`) before running tests against a real MySQL/MariaDB database:

```bash
cp .env.test.example .env.test
```

Set these variables in **`.env.test`**:
- `TEST_DB_HOST`, `TEST_DB_PORT`, `TEST_DB_USER`, `TEST_DB_PASSWORD`, `TEST_DB_NAME`
- `ALLOW_NON_TEST_DB=true` *(required only when `TEST_DB_NAME` does not include the word `test`, such as single-DB cloud hosting)*
- `ENABLE_EVAL_HOOKS=true`

Import `sql/schema.sql` once if targeting a fresh local database (`mirro_test` is auto-created and schema-bootstrapped if permissions allow).

### Run Everything in One Command + Generate HTML Report

```bash
npm test
```

Running **`npm test`** (`node tests/run-all.mjs`) executes all **181 checks across all 6 test sets** (all 20 real-MySQL integration files + `tests/api-rbac.test.js` by auto-starting a temporary server, plus `src/**/*.js` coverage) and saves the full visual report to:

- **`tests/reports/test-report.html`** *(open in any browser)*
- **`tests/reports/test-report.md`**

> **Note:** `npm test` does **not** run Playwright browser E2E (`test:e2e`) or k6 load tests (`test:load`). Those two **must be run separately** against a running server with `ENABLE_EVAL_HOOKS=true`.

Separate / targeted commands:

```bash
# Individual backend subsets (already included in npm test)
npm run test:integration          # All 20 real-MySQL integration files (170 checks) without Set 5/HTML report
npm run test:security             # M1 auth lifecycle, IDOR, cross-workspace & share-link security
npm run test:eval                 # Phase 8 eval API contracts & live WS sync
npm run test:restart-perf         # True server.js restart recovery & 2,000-object benchmark
npm run test:coverage             # Integration suite with coverage output

# NOT included in npm test — must be run separately (with ENABLE_EVAL_HOOKS=true on running server):
npm install -D @playwright/test
npm run test:e2e    # Auto-detects the installed browser

# Load test (install k6 once: winget install k6 --source winget | brew install k6 | https://grafana.com/docs/k6/latest/set-up/install-k6/)
npm run test:load
```

Additional QA tracking & failure artifacts are saved to **`TEST_REPORT.md`** and **`test-results/`**.

---

## Technical Documentation

| Document | Description |
| --- | --- |
| [Project Setup Guide](./docs/01-project-setup/setup-guide.md) | Prerequisites, `.env` variables, MySQL import, running & troubleshooting |
| [Software Architecture](./docs/02-architecture/architecture.md) | Layered architecture overview & 6 standalone diagram pages (`diagrams/`) |
| [System Design](./docs/03-system-design/system-design.md) | HLD, LLD, scalability, rate limiting, CAP theorem, caching, security & diagram pages |
| [Database Design](./docs/04-database-design/database-design.md) | 16-table Data Dictionary, constraints, indexes & standalone ERD pages (`diagrams/`) |
| [API Reference](./docs/05-api-documentation/api-reference.md) | Every HTML & REST route with auth roles, validation, payloads & status codes |
| [UML & Workflows](./docs/06-workflows/workflows.md) | Directory of 24 standalone UML & M1–M5 sequence/flow diagram pages |
| [Testing Strategy](./docs/07-testing/testing-strategy.md) | Test pyramid, mocking design, naming standards & QA metrics |
| [Unit Testing Guide](./docs/07-testing/unit-testing-guide.md) | How to run `npm test`, read HTML/Markdown reports & write unit tests |
| [Automated Test Report](./TEST_REPORT.md) | Full M1–M5 mapping, suite status table, defects, benchmarks & runnable commands |
