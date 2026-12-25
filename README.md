# Mirro — Collaborative Whiteboard

A lightweight, production-minded collaborative whiteboard built with **HTML5 + CSS3 + Vanilla JS (HiDPI Canvas 2D)**, **Node.js 22 (Express 5 ESM)**, and **MySQL 8+ / MariaDB**, engineered for low-RAM environments (**2 GB locally**, **160–256 MB cloud hosting**).

---

## Key Features (Milestones M1 & M2 Complete)

- **Auth & Sessions:** Salted `scrypt` passwords, SHA-256 hashed 256-bit Bearer tokens, safe `?next=` redirects, and anti-flash page guards.
- **Workspaces & Boards Hub:** Auto-provisioned `Personal` workspace, workspace CRUD with safe board fallback on delete, private workspace name masking, dynamic MySQL templates (`is_active`), one-click blank board creation (`Untitled - <date time>`), search, and **Shared with me** filter.
- **Per-Board RBAC & Sharing:** `owner > editor > commenter > viewer` server-side enforcement, collaborator invites by email, expiring `/share/:token` links, `Shared by` attribution, and a generic Access Denied board view.
- **Canvas 2D Engine (M2):** Viewport-culled HiDPI Canvas supporting **7 object types** (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, signed `connector`, `frame`), pan/zoom, marquee multi-select, move/resize/rotate/endpoint drag, colors & board canvas backgrounds, 5 fonts with bold/italic/alignment, atomic frame+children mirroring, persistent `z_index` layers with hidden-object picker, transactional batch updates, and 50-step Undo/Redo.
- **Auditability:** Shared per-board activity feed (`activity_logs`), private per-user audit history (`user_audit_logs`), and an env-gated eval hook (`POST /api/eval/session`).
- **Roadmap:** M3 (Realtime `ws` + `yjs` CRDT sync & presence), M4 (Snapshots & history), M5 (Comments & `@mentions`), M6 (Async AI Facilitator & exports).

---

## Technology Stack

- **Frontend:** Plain HTML5, modular CSS3, Vanilla JavaScript (HiDPI Canvas 2D, `sessionStorage` auth)
- **Backend:** Node.js 22 (`"type": "module"`), Express 5.1 (`dotenv`, `express`, `mysql2`)
- **Database:** MySQL 8+ / MariaDB 10.6+ (11 normalized tables defined in `sql/schema.sql`)
- **Testing:** Built-in `node --test`, `node:vm`, `module.registerHooks`, and `--experimental-test-coverage`

---

## Architecture Overview

Mirro runs as a **feature-based modular monolith** from root `server.js`:
- `src/app.js` wires JSON parsing, static `public/` assets, 6 clean HTML routes, 9 feature routers (`src/modules/*`), and centralized error handling.
- Each feature domain separates **routes → controllers → validation → services → models**, backed by pure zero-DB utilities (`src/utils/`) and shared RBAC middleware (`src/middleware/auth.middleware.js`).
- The whiteboard UI under `public/js/` is split into shared `core/`, `components/`, `pages/`, and 9 focused `board/` modules.

---

## Folder Structure

```text
acio-hackathon-mirro/
├── server.js                      # Application entrypoint (Express + MySQL check + schema sync)
├── package.json
├── .env.example
├── README.md
├── sql/
│   └── schema.sql                 # 11 MySQL tables + 3 starter templates
├── src/
│   ├── app.js                     # Express assembly (HTML routes, API routers, error middleware)
│   ├── config/env.js              # Centralized process.env settings & pool defaults
│   ├── constants/                 # Allowed types, fonts, alignments, RBAC ranks, default styles
│   ├── database/                  # mysql2 connection pool (connectionLimit: 5)
│   ├── middleware/                # asyncHandler, requireAuth, requireBoardRole, errorMiddleware
│   ├── utils/                     # Pure crypto, validation, geometry/mirror/layer math, formatting, logger
│   └── modules/                   # health, authentication, workspaces, templates, boards, objects, sharing, logs, eval
├── public/
│   ├── *.html                     # login, signup, dashboard, board, share
│   ├── css/                       # base/, pages/, board/
│   └── js/                        # core/, components/, pages/, board/ (9 Canvas modules)
├── tests/
│   ├── setup/test-setup.js        # Mock req/res, pool loader hook, node:vm browser loader
│   ├── unit/                      # auth, validation, business-logic, client-modules
│   ├── integration/               # schema, pool, eval gate & SQLi audits
│   ├── reports/                   # Auto-generated plain-English HTML & Markdown test reports
│   ├── run-all.mjs                # Unified 4-set runner + coverage + report generator
│   ├── json-reporter.mjs          # Structured NDJSON test event reporter
│   ├── unit.test.js               # Quick 21-test helper smoke suite
│   ├── api-rbac.test.js           # Live HTTP + MySQL + 4-role RBAC suite
│   └── QA_TEST_PLAN.md            # Test case matrix & QA report
└── docs/                          # Complete technical documentation & Mermaid diagrams
```

---

## Quick Start & Testing

```bash
npm install
cp .env.example .env              # Configure DB_HOST, DB_USER, DB_PASSWORD, DB_NAME
mysql -u root -p mirro < sql/schema.sql
npm start                         # Starts http://localhost:3000 (256 MB heap cap)
```

Run automated checks:

```bash
npm test                          # Runs all 4 test sets + coverage & saves plain-English reports in tests/reports/
```

When you also want to include live MySQL/API checks (Set 4), temporarily set `ENABLE_EVAL_HOOKS=true` in `.env`, run `npm start` in one terminal, and run `npm test` in a second terminal (otherwise Set 4 is cleanly marked `Skipped`).

Individual suites are also available if needed:

```bash
npm run test:smoke                # Quick 21 core helper tests (offline)
npm run test:qa                   # 55 unit, middleware, client & DB contract tests (offline)
npm run test:coverage             # Same 55 QA tests with line/branch/function coverage table
npm run test:api                  # Live API + 4-role RBAC suite only (requires MySQL + ENABLE_EVAL_HOOKS=true)
```

---

## Technical Documentation

| Document | Description |
| --- | --- |
| [Project Setup Guide](./docs/01-project-setup/setup-guide.md) | Prerequisites, `.env` variables, MySQL import, running & troubleshooting |
| [Software Architecture](./docs/02-architecture/architecture.md) | Layered architecture overview & 6 Mermaid architecture/dependency diagrams |
| [System Design](./docs/03-system-design/system-design.md) | HLD, LLD, scalability, rate limiting, CAP theorem, caching, security & reliability |
| [Database Design](./docs/04-database-design/database-design.md) | ERD, table relationships, constraints, indexes & 11-table Data Dictionary |
| [API Reference](./docs/05-api-documentation/api-reference.md) | Every HTML & REST route with auth roles, validation, payloads & status codes |
| [UML & Workflows](./docs/06-workflows/workflows.md) | Use-case, activity, sequence, class, component & state diagrams |
| [Testing Strategy](./docs/07-testing/testing-strategy.md) | Test pyramid, mocking design, naming standards & QA metrics |
| [Unit Testing Guide](./docs/07-testing/unit-testing-guide.md) | How to run, interpret, troubleshoot & write unit tests + coverage reports |
| [QA Test Plan](./tests/QA_TEST_PLAN.md) | Executed 55-case QA matrix, defect log & final sign-off |
