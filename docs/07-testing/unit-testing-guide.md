# Mirro — Unit Testing Execution Guide

A practical, step-by-step guide to configuring, running, reading coverage reports, and writing unit tests in **Mirro** (`acio-hackathon-mirro`).

---

## 1. Testing Environment Setup

| Item | Actual Project Configuration |
| --- | --- |
| **Node.js Version** | `20+` (`22.24.0` used for development & `--experimental-test-coverage`) |
| **npm Version** | `10+` |
| **Testing Framework** | **Node.js built-in test runner (`node:test`)** + **`node:assert/strict`** (no Jest or extra packages needed) |
| **Test Dependencies** | Zero extra `devDependencies`; runs directly with standard Node 22 + project `npm install` (`dotenv`, `express`, `mysql2`, `ws`, `yjs`) |
| **Environment Variables for Unit Tests** | **None required.** Unit tests mock MySQL via `tests/setup/test-setup.js` and run completely offline. |
| **Environment Variables for Live API Tests (`test:api`)** | `.env` with valid `DB_*` credentials and `ENABLE_EVAL_HOOKS=true` |

Install base project packages once:

```bash
npm install
```

---

## 2. Unit Test Folder Structure

```text
tests/
├── setup/
│   └── test-setup.js              # Registers pool mock hook + creates mock Express req/res & node:vm browser loader
├── unit/
│   ├── auth.test.js               # TC_AUTH_001..015 (scrypt, SHA-256 tokens, RBAC, requireAuth, requireBoardRole)
│   ├── validation.test.js         # TC_VAL_001..012 (allowlists, bounds clamping, rotation, XSS color guard, JSON)
│   ├── business-logic.test.js     # TC_BL_001..014 (IDs, bounds, layer ordering, mirror geometry, hidden objects)
│   ├── client-modules.test.js     # TC_CLIENT_001..009 (public/js/core/undo.js + public/js/core/api.js + editor)
│   ├── realtime-gateway.test.js   # TC_WS_001..007 (WS path/token auth, 401/403/404, keepalive, cleanup)
│   ├── realtime-crdt.test.js      # TC_CRDT_001..010 + TC_SHARE_001 (sanitizer, room, merge, RBAC, DB flush, share links, 12-editor stress, activity logs)
│   ├── realtime-client.test.js    # TC_CLIENT_RT_001..007 (yjs.min.js sync, clock/undo, offline queue & watchdog, batch, live access)
│   └── realtime-presence.test.js  # TC_PRES_001..007 (presence sanitizer, WS cursor/selection/drag relay, badges, expiry)
├── integration/
│   └── database.test.js           # TC_DB_001..008 (schema.sql tables/FKs/seeds, pool config, eval gate, SQLi audit)
├── reports/
│   ├── test-report.html           # Auto-generated plain-English HTML report (npm test)
│   └── test-report.md             # Auto-generated plain-English Markdown report (npm test)
├── run-all.mjs                    # Runs all 4 sets in one command & builds HTML/Markdown reports
├── json-reporter.mjs              # NDJSON reporter for clean terminal & report output
├── unit.test.js                   # Quick 21-test helper smoke suite
├── api-rbac.test.js               # End-to-end HTTP + 4-role RBAC test suite (requires running MySQL + server)
└── QA_TEST_PLAN.md                # Detailed test case matrix and defect log
```

---

## 3. Running All Tests in One Command

Run all **4 test sets + code coverage + plain-English reports** with a single command:

```bash
npm test
```

> **Generated Reports:** Every `npm test` run automatically saves a clean, non-technical summary to **`tests/reports/test-report.html`** (open in any web browser) and **`tests/reports/test-report.md`**. Set 4 runs live automatically if Express + MySQL + `ENABLE_EVAL_HOOKS=true` are active, or is cleanly marked `Skipped` offline without failing the run.

### Running a Specific Test File (Optional)

```bash
node --test tests/unit/auth.test.js
node --test tests/unit/validation.test.js
node --test tests/unit/business-logic.test.js
node --test tests/unit/client-modules.test.js
node --test tests/unit/realtime-gateway.test.js
node --test tests/unit/realtime-crdt.test.js
node --test tests/unit/realtime-client.test.js
node --test tests/unit/realtime-presence.test.js
node --test tests/integration/database.test.js
```

> **Note:** Watch mode (`node --test --watch tests/unit/*.test.js`) is supported natively by Node 22 if desired during local development.

---

## 4. Understanding Test Results

`node --test` outputs clear per-test statuses:

- **PASS (`✔`)**: All assertions in the test resolved without throwing.
- **FAIL (`✖`)**: An assertion failed (`AssertionError`) or an unexpected exception occurred; Node prints expected vs actual diffs and the exact file/line stack trace.
- **SKIP (`-`)**: Only occurs if `{ skip: true }` is passed explicitly (Mirro's 90 unit/integration cases have `0` skipped tests).

### Example Successful Output (`npm test`)

```text
--- Set 1 — Core Whiteboard & Helper Checks (21 Checks) ---
  01. [PASS] (Check 01) Board roles follow owner > editor > commenter > viewer permissions
  ...
--- Core Backend Code Coverage ---
  Lines: 100.00% | Branches: 97.96% | Functions: 100.00%

=== Final Result ===
Total: 120 | Passed: 111 | Failed: 0 | Skipped: 9
Saved readable HTML report : tests/reports/test-report.html
Saved Markdown report      : tests/reports/test-report.md
```

### Example Failed Assertion Output

```text
✖ TC_VAL_004 | clampCoord clamps extremes and non-finite values
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected
    [
  +   100000,
  -   999999
    ]
      at TestContext.<anonymous> (file:///.../tests/unit/validation.test.js:35:12)
```

---

## 5. Code Coverage Report

Running `npm run test:coverage` (and `npm test`) captures Node's native `--experimental-test-coverage` metrics across core backend and realtime modules (`board.constants.js`, `auth.middleware.js`, `realtime.auth.js`, `realtime.presence.js`, `realtime.sync.js`, `board-geometry.js`, `crypto.js`, `format.js`, `validation.js`), printing **Lines**, **Branches**, and **Functions** percentages.

### Verified Coverage Results (Actual Execution — `npm run test:coverage`, 88/88 PASS)

| File | Line % | Branch % | Funcs % |
| --- | --- | --- | --- |
| `src/constants/board.constants.js` | `100.00%` | `100.00%` | `100.00%` |
| `src/middleware/auth.middleware.js` | `100.00%` | `100.00%` | `100.00%` |
| `src/modules/realtime/realtime.auth.js` | `100.00%` | `100.00%` | `100.00%` |
| `src/modules/realtime/realtime.presence.js` | `100.00%` | `98.11%` | `100.00%` |
| `src/modules/realtime/realtime.sync.js` | `100.00%` | `98.88%` | `100.00%` |
| `src/utils/board-geometry.js` | `100.00%` | `97.12%` | `100.00%` |
| `src/utils/crypto.js` | `100.00%` | `91.30%` | `100.00%` |
| `src/utils/format.js` | `100.00%` | `100.00%` | `100.00%` |
| `src/utils/validation.js` | `100.00%` | `98.82%` | `100.00%` |
| **All covered files** | **`100.00%`** | **`97.97%`** | **`100.00%`** |

---

## 6. Mocking and Test Data

`tests/setup/test-setup.js` provides two isolation utilities:
1. **`setMockPoolHandlers({ execute, query, getConnection })`:** Uses Node's `registerHooks` loader to intercept `src/database/pool.js` so `requireAuth()` and `requireBoardRole()` run without touching MySQL.
2. **`loadBrowserScript(relativePath, globals)`:** Reads client files such as `public/js/core/api.js` or `public/js/core/undo.js` into a fresh `node:vm` sandbox with fake `sessionStorage`, `fetch`, and keyboard DOM nodes.

> Production or local MySQL data is never modified when running `npm test` offline.

---

## 7. Writing New Unit Tests

Example: testing a helper such as `normalizeRotation(value)` from `src/utils/validation.js`:

1. Choose the matching feature file (e.g., `tests/unit/validation.test.js`).
2. Add a `test('TC_VAL_013 | ...', ...)` inside `describe(...)` covering positive, negative, and boundary cases:
   ```js
   import assert from 'node:assert/strict';
   import { describe, test } from 'node:test';
   import { normalizeRotation } from '../../src/utils/validation.js';

   describe('Validation utilities', () => {
     test('TC_VAL_013 | normalizeRotation wraps negative and overflow angles', () => {
       assert.equal(normalizeRotation(45), 45);        // positive
       assert.equal(normalizeRotation(-45), 315);      // negative boundary
       assert.equal(normalizeRotation('bad'), 0);      // invalid fallback
     });
   });
   ```
3. Execute `npm test` and verify the plain-English report shows your new check passing with `0` failures.

---

## 8. Troubleshooting Common Issues

| Problem | Cause | Fix |
| --- | --- | --- |
| `Unknown option --experimental-test-coverage` | Node.js older than 20 | Upgrade to Node.js `22+` (`node -v`) |
| `Cannot find package 'dotenv'` | Missing dependencies | Run `npm install` in `acio-hackathon-mirro` |
| `ERR_MODULE_NOT_FOUND` in test import | Incorrect relative path after refactor | Verify imports target `../../src/...` and always include `.js` extension |
| Cross-realm `deepEqual` mismatch on `node:vm` objects | Objects created inside `vm` use a separate `Object` prototype | Normalize via `JSON.parse(JSON.stringify(val))` or assert scalar fields explicitly before `assert.deepEqual` |
| `Error: Unexpected content type` inside Yjs in `node:vm` | Host-realm intrinsics (`Object`, `Array`, `String`, `Number`, `Map`, etc.) passed to `vm.createContext()` break Yjs `constructor` checks | Do not pass built-in JS constructors from the host realm into `vm.createContext()` |
| Yjs warning `Add Yjs type to a document before reading data` | Reading `.get()` on a new `Y.Map` before attaching it to the `Y.Doc` | Call `objectsMap.set(id, yMap)` before reading or mutating fields on `yMap` |
| Set 4 shows `Skipped` in `npm test` | Live server, MySQL, or `ENABLE_EVAL_HOOKS=true` is not active | Expected offline; to include Set 4 live, run `npm start` with MySQL & `ENABLE_EVAL_HOOKS=true` in `.env` |

---

## 9. Test Execution Summary (Actual Latest Run)

- **Orchestrated suite:** `npm test` (`tests/run-all.mjs`) defines all 4 sets (`118` total items across Sets 1–4) and saves `tests/reports/test-report.html` and `tests/reports/test-report.md`.
- **Verified offline runs:** **`109 / 109` passed** (`21/21` in `node --test tests/unit.test.js` + `88/88` in `npm run test:coverage` across all 8 unit suites and `tests/integration/database.test.js`).
- **Failed / Skipped:** **0** failed in the verified runs above, **9** Set 4 live API/RBAC groups auto-skipped offline *(automatically run when Express + MySQL + `ENABLE_EVAL_HOOKS=true` are active)*.
- **Coverage (`npm run test:coverage`):** **100.00% line**, **97.97% branch**, **100.00% function** across 9 covered `src/` modules.

---

## 10. Continuous Testing Recommendations

> **Note:** No CI/CD workflow (`.github/workflows/`) is configured in the repository at this time.

Recommended next steps:
1. Run `npm test` locally before every commit and review `tests/reports/test-report.html`.
2. Add a GitHub Actions workflow on pull requests that executes `npm test` (with a MySQL 8 service container and `ENABLE_EVAL_HOOKS=true` so all 4 sets run in CI).
