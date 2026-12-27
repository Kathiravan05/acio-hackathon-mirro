# Mirro — Testing Strategy

Overview of Mirro's real-MySQL test architecture, tooling choices, test-data isolation, coverage reporting, and single-command execution.

---

## 1. Testing Framework Choice & Rationale

Mirro is an ESM zero-build application sized for **256 MB RAM** cloud hosting with five runtime packages (`dotenv`, `express`, `mysql2`, `ws`, `yjs`). All automated testing runs natively on **Node.js 22**:

- **Runner:** Node 22 built-in `node:test` (`describe`, `test`, `beforeEach`)
- **Assertions:** `node:assert/strict`
- **Real Database Verification:** Dedicated `.env.test` MySQL/MariaDB pool (`tests/setup/test-db.js`) enforcing `STRICT_TRANS_TABLES` per connection — zero fake/mock DB passes
- **Browser Sandbox:** `node:vm` executing client `public/js/` modules (`yjs.min.js`, `realtime-sync.js`, `core/`, `board/`, `components/`) against live WS/MySQL backends
- **Coverage:** Built-in `node --test --experimental-test-coverage --test-coverage-include=src/**/*.js`
- **Single-Command Reporting:** `npm test` (`tests/run-all.mjs`) runs all **178 checks** across Sets 1–6 and writes **`tests/reports/test-report.html`** and **`tests/reports/test-report.md`**

---

## 2. Test Pyramid & Sets (178 Total Checks in `npm test`)

1. **Sets 1–4 & 6 (`tests/integration/*.test.js` — 20 files, 167 real-MySQL checks):**
   - Exercises real SQL schema constraints (`sql/schema.sql`), auth/RBAC middleware, geometry/validation, Yjs CRDT synchronization + browser VM client queues, presence relay, M4 snapshot compaction/restore, M5 comments/notifications, IDOR security boundaries, eval APIs, true child-process server restarts, and the 2,000-object cold-load benchmark (`TC_M4_BENCH_2000`, `TC_M4_005`).
2. **Set 5 (`tests/api-rbac.test.js` — 11 end-to-end feature groups):**
   - Exercises full HTTP + WebSocket + MySQL 4-role RBAC (`owner`, `editor`, `commenter`, `viewer`) against an isolated `server.js` instance auto-started by `npm test` using `.env.test` (unless `MIRRO_TEST_URL` is explicitly passed).
3. **Optional External Suites (when tools are installed):**
   - `tests/e2e/*.spec.js`: Playwright browser specs (auto-detects the installed browser and starts an isolated `.env.test` server on port `3101`).
   - `tests/load/run-load.mjs` (`tests/load/mirro-load.js`): k6 load & 2,000-object benchmark against an isolated `.env.test` server (requires `k6`).

---

## 3. Test Data Isolation

- **Strict Test Env:** `tests/setup/test-db.js` loads only `.env.test` (`TEST_DB_*`) and never falls back to `.env` (`DB_*`) or reuses a running port-3000 app server unless `MIRRO_TEST_URL` is explicitly set.
- **Safety Guard:** Refuses to run against any database whose name omits `test` unless `ALLOW_NON_TEST_DB=true` is explicitly configured in `.env.test`.
- **Clean Teardown:** Suites generate uniquely prefixed test users, workspaces, and boards and delete their test records in `after` / `finally` hooks.

See [Automated Testing & HTML Report Guide](./unit-testing-guide.md) for `.env.test` setup and running `npm test`.
