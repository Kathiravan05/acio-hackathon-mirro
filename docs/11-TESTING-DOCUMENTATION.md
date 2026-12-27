# 11 — Testing Documentation

## 1. Testing Strategy
Mirro uses layered automated testing combining pure unit tests, real-MySQL integration tests, security/RBAC tests, eval API child-process tests, Playwright E2E specs, and k6 load scripts.

See [../TEST_REPORT.md](../TEST_REPORT.md) for the verified real-MySQL execution report.

## 2. Test Inventory (191 Test Cases Across 27 Files)

| Layer | Folder / File | Files | Cases | Coverage |
|---|---|---:|---:|---|
| Pure Unit (no DB) | `tests/unit/ai-facilitator.test.js` | 1 | 10 | M6 AI validation, layout, overlap safety, voice diagram intent, CRDT field merge/undo, worker queue, Redis Pub/Sub |
| Integration & Security | `tests/integration/*.test.js` | 20 | 170 | M1–M5 auth, RBAC, IDOR, validation, canvas, client modules, WS gateway, CRDT rooms, presence, history, 2K benchmark, comments, eval API |
| Live-Server RBAC | `tests/api-rbac.test.js` | 1 | 1 (11 groups) | Full RBAC sweep against running server (`MIRRO_TEST_URL`) |
| Browser E2E | `tests/e2e/m1..m5*.spec.js` | 5 | 10 | Auth/RBAC, canvas, realtime, history/perf, comments |
| Load Testing | `tests/load/mirro-load.js` | — | 2 scenarios | k6 concurrent load harness |

## 3. Milestone Coverage Matrix

| Milestone | Integration / API | Unit | Playwright E2E | Notes |
|---|---|---|---|---|
| **M1** Auth & RBAC | Covered | — | `m1-auth-rbac.spec.js` (3) | Real DB + security tests |
| **M2** Canvas | Covered | — | `m2-canvas.spec.js` (2) | Includes validation & styling |
| **M3** Realtime CRDT | Covered | — | `m3-realtime.spec.js` (2) | Includes presence & offline |
| **M4** History & 2K Perf | Covered | — | `m4-history-perf.spec.js` (2) | `TC_M4_BENCH_2000` measured `1,071.5 ms` |
| **M5** Comments | Covered | — | `m5-comments.spec.js` (1) | Threads, `@mentions`, notifications |
| **M6 & Bonus** AI + Redis | Not yet added | `ai-facilitator.test.js` (10) | Not yet added | Unit tests verified `10/10` passing |

## 4. Test Commands (from `acio-hackathon-mirro/`)

```bash
# Pure M6 AI & Redis unit tests (no MySQL required)
node --test --test-reporter=spec tests/unit/ai-facilitator.test.js

# Full test runner (all suites configured in tests/run-all.mjs)
npm test

# All 20 real-MySQL integration suites
npm run test:integration

# Targeted suites
npm run test:smoke
npm run test:security
npm run test:eval
npm run test:restart-perf
npm run test:api

# Playwright E2E — requires running server with ENABLE_EVAL_HOOKS=true
# Install once (auto-detects local browser; if none installed, also run: npx playwright install chromium)
npm install -D @playwright/test
npm run test:e2e

# k6 load test — requires running server with ENABLE_EVAL_HOOKS=true
# Install once:
#   Windows: winget install k6 --source winget
#   macOS:   brew install k6
#   Linux / other: https://grafana.com/docs/k6/latest/set-up/install-k6/
npm run test:load
```

## 5. Last Verified Results (Do Not Assume Unrun Suites Passed)
- **`tests/unit/ai-facilitator.test.js`:** **10 / 10 PASSED** (latest run in this environment, including overlap-safe clustering, voice diagram intent detection, and Redis URL normalization).
- **Real-MySQL integration (`TEST_REPORT.md`, 2026-12-26):** **167 / 167 PASSED** against AlwaysData MariaDB (`3` newer regression tests — `TC_M5_012`, `TC_CLIENT_RT_011`, `TC_CRDT_012` — await re-run against a live MySQL instance).
- **Not Executed in Container:** `tests/api-rbac.test.js`, `tests/e2e/*.spec.js` (no Playwright browser binary), and `tests/load/mirro-load.js` (no `k6` binary).

## 6. Test Database Setup
Configure `.env.test` (never commit real secrets) pointing to an isolated MySQL/MariaDB database imported with `sql/schema.sql`. `tests/setup/test-db.js` enables `STRICT_TRANS_TABLES` per connection to match production pool behavior.

## Related Documentation
- [../TEST_REPORT.md](../TEST_REPORT.md)
- [14-KNOWN-LIMITATIONS.md](./14-KNOWN-LIMITATIONS.md)
