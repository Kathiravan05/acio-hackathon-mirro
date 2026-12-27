# Mirro — Automated Testing & HTML Report Guide

A practical, step-by-step guide to configuring **`.env.test`**, running all **178** real-MySQL checks in **one command**, and viewing the generated HTML report (`tests/reports/test-report.html`).

---

## 1. Environment File Setup (`.env.test`)

Before running tests, copy `.env.test.example` to **`.env.test`** inside `acio-hackathon-mirro/`:

```bash
cp .env.test.example .env.test
```

Configure these variables inside **`.env.test`** (`tests/setup/test-db.js` loads `.env.test` only and never falls back to `.env`):

| Variable | Example / Default | Purpose |
| --- | --- | --- |
| `TEST_DB_HOST` | `127.0.0.1` | MySQL / MariaDB host |
| `TEST_DB_PORT` | `3306` | MySQL / MariaDB port |
| `TEST_DB_USER` | `root` | Database user |
| `TEST_DB_PASSWORD` | `""` | Database password |
| `TEST_DB_NAME` | `mirro_test` | Target test database schema |
| `ALLOW_NON_TEST_DB` | `false` | Set **`true`** only if `TEST_DB_NAME` does not include the word `test` (e.g., single-DB cloud hosting) |
| `ENABLE_EVAL_HOOKS` | `true` | Enables `/api/eval/session` inside isolated test runs |

> **Note on `.env`:** `.env` (`DB_*`) is only used when starting the application server (`npm start` / `server.js`). All automated suites (`npm test`, `npm run test:e2e`, and `npm run test:load`) read **`.env.test`** and automatically start their own isolated test server unless `MIRRO_TEST_URL` is explicitly set.

---

## 2. Single Command to Run All Tests & Save HTML Report

From inside `acio-hackathon-mirro/`, run:

```bash
npm test
```

That single command (`node tests/run-all.mjs`) performs everything automatically:
1. Connects to real MySQL/MariaDB via `.env.test` and ensures all 16 schema tables exist.
2. Runs **all 20 real-MySQL integration files (`167` tests)** across Sets 1, 2, 3, 4, and 6 with `--experimental-test-coverage` across `src/**/*.js`.
3. Auto-starts a temporary `server.js` child process (with `ENABLE_EVAL_HOOKS=true` on a free local port) and runs **Set 5 (`tests/api-rbac.test.js`, `11` live HTTP + 4-role RBAC groups)**, then shuts it down cleanly.
4. Saves the formatted visual report to:
   - **`tests/reports/test-report.html`** *(open directly in any browser)*
   - **`tests/reports/test-report.md`**

---

## 3. Test Suite Layout (`tests/`)

```text
tests/
├── setup/
│   └── test-db.js                 # Real-MySQL test bootstrap (.env.test), strict sql_mode, browser VM loader
├── integration/                   # 20 real-MySQL test files (167 checks)
│   ├── core-db.test.js            # Set 1: M1-M5 core contracts (21 checks)
│   ├── auth-core-db.test.js       # Set 2: scrypt, tokens, RBAC middleware (7 checks)
│   ├── validation-db.test.js      # Set 2: Input & color clamping / allowlists (12 checks)
│   ├── business-logic-db.test.js  # Set 2: Geometry, bounds, layers, frame mirror (14 checks)
│   ├── module-core-db.test.js     # Set 2: Sharing UI, history drawer, comments UI (11 checks)
│   ├── canvas-modules-db.test.js  # Set 2: Hit-testing & stack detection (5 checks)
│   ├── client-modules-db.test.js  # Set 2: Client API/undo/editor VM integration (9 checks)
│   ├── realtime-client-db.test.js # Set 2: Browser Yjs CRDT, offline queue, reconnect (10 checks)
│   ├── schema-security-db.test.js # Set 3: 16 SQL tables, indexes, templates, SQLi checks (8 checks)
│   ├── db-real.test.js            # Set 4: Real MySQL pool, strict ENUM, constraints (6 checks)
│   ├── auth-db.test.js            # Set 4: Live DB auth flows (8 checks)
│   ├── services-db.test.js        # Set 4: Service layer integration (5 checks)
│   ├── realtime-gateway-db.test.js# Set 4: WS auth, keepalive, 4003/401/403 (10 checks)
│   ├── realtime-crdt-db.test.js   # Set 4: Server Yjs rooms, concurrency, DB flush (11 checks)
│   ├── realtime-presence-db.test.js# Set 4: Cursors, selections, drag relay (3 checks)
│   ├── history-m4-db.test.js      # Set 4: Compaction, restore, TC_M4_005 2K seed (8 checks)
│   ├── comments-m5-db.test.js     # Set 4: Comments, @mentions, notifications (8 checks)
│   ├── m1-security-db.test.js     # Set 6: IDOR & cross-workspace privilege isolation (3 checks)
│   ├── eval-api-db.test.js        # Set 6: Eval API contracts & live WS sync (5 checks)
│   └── m4-restart-perf-db.test.js # Set 6: Child-process restart & TC_M4_BENCH_2000 (3 checks)
├── api-rbac.test.js               # Set 5: 11 end-to-end HTTP + 4-role RBAC groups
├── reports/
│   ├── test-report.html           # Auto-generated HTML report from `npm test`
│   └── test-report.md             # Auto-generated Markdown report from `npm test`
├── json-reporter.mjs              # NDJSON reporter feeding tests/run-all.mjs
└── run-all.mjs                    # Single-command unified runner
```

---

## 4. Troubleshooting Common Issues

| Problem | Cause | Fix |
| --- | --- | --- |
| `Refusing destructive test operations on database ...` | `TEST_DB_NAME` doesn't contain `test` and `ALLOW_NON_TEST_DB` is false | Set `ALLOW_NON_TEST_DB=true` in `.env.test` (or use `TEST_DB_NAME=mirro_test`) |
| Set 1–6 report `BLOCKED` | MySQL host unreachable or invalid credentials in `.env.test` | Verify `TEST_DB_HOST`, `TEST_DB_PORT`, `TEST_DB_USER`, `TEST_DB_PASSWORD`, `TEST_DB_NAME` |
| `Cannot find package 'dotenv'` | Dependencies not installed | Run `npm install` in `acio-hackathon-mirro/` |
| `Unknown option --experimental-test-coverage` | Node.js older than 20 | Upgrade to Node.js `22+` (`node -v`) |
