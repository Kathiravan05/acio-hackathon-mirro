# Mirro — Unit Testing Execution Guide

A practical, step-by-step guide to configuring, running, reading coverage reports, and writing unit tests in **Mirro** (`acio-hackathon-mirro`).

---

## 1. Testing Environment Setup

| Item | Actual Project Configuration |
| --- | --- |
| **Node.js Version** | `20+` (`22.24.0` used for development & `--experimental-test-coverage`) |
| **npm Version** | `10+` |
| **Testing Framework** | **Node.js built-in test runner (`node:test`)** + **`node:assert/strict`** (no Jest or extra packages needed) |
| **Test Dependencies** | Zero extra `devDependencies`; runs directly with standard Node 22 + project `npm install` (`dotenv`, `express`, `mysql2`) |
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
│   ├── auth.test.js               # TC_AUTH_001..014 (scrypt, SHA-256 tokens, RBAC, requireAuth, requireBoardRole)
│   ├── validation.test.js         # TC_VAL_001..012 (allowlists, bounds clamping, rotation, XSS color guard, JSON)
│   ├── business-logic.test.js     # TC_BL_001..013 (IDs, bounds, layer ordering, mirror geometry, hidden objects)
│   └── client-modules.test.js     # TC_CLIENT_001..008 (public/js/core/undo.js + public/js/core/api.js)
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

## 3. Running Unit Tests

Actual scripts configured in `package.json`:

```bash
# 1. Run ALL 4 test sets + coverage in ONE command and save plain-English HTML & Markdown reports
npm test
# (Alias: npm run test:all)

# 2. Run quick helper unit smoke suite only (21 tests)
npm run test:smoke

# 3. Run the 55-case QA unit + mocked middleware + client + DB contract suite only
npm run test:qa

# 4. Run the 55-case QA suite with Node terminal coverage table
npm run test:coverage

# 5. Run live HTTP API & 4-role RBAC suite only (requires running server + MySQL + ENABLE_EVAL_HOOKS=true)
npm run test:api
```

> **Generated Reports:** Every `npm test` run automatically saves a clean, non-technical summary to **`tests/reports/test-report.html`** (open in any web browser) and **`tests/reports/test-report.md`**. Set 4 runs live automatically if Express + MySQL + `ENABLE_EVAL_HOOKS=true` are active, or is cleanly marked `Skipped` offline without failing the run.

### Running a Specific Feature Test File

```bash
node --test tests/unit/auth.test.js
node --test tests/unit/validation.test.js
node --test tests/unit/business-logic.test.js
node --test tests/unit/client-modules.test.js
node --test tests/integration/database.test.js
```

> **Note:** Watch mode (`node --test --watch tests/unit/*.test.js`) is supported natively by Node 22 if desired during local development.

---

## 4. Understanding Test Results

`node --test` outputs clear per-test statuses:

- **PASS (`✔`)**: All assertions in the test resolved without throwing.
- **FAIL (`✖`)**: An assertion failed (`AssertionError`) or an unexpected exception occurred; Node prints expected vs actual diffs and the exact file/line stack trace.
- **SKIP (`-`)**: Only occurs if `{ skip: true }` is passed explicitly (Mirro's 55 unit/integration cases have `0` skipped tests).

### Example Successful Output (`npm test`)

```text
--- Set 1 — Core Whiteboard & Helper Checks (21 Checks) ---
  01. [PASS] (Check 01) Board roles follow owner > editor > commenter > viewer permissions
  ...
--- Core Backend Code Coverage ---
  Lines: 100.00% | Branches: 93.77% | Functions: 100.00%

=== Final Result ===
Total: 85 | Passed: 76 | Failed: 0 | Skipped: 9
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

Run:

```bash
npm run test:coverage
```

This runs Node's native `--experimental-test-coverage` profiler over the configured `--test-coverage-include` targets in `package.json` (`board.constants.js`, `auth.middleware.js`, `crypto.js`, `validation.js`, `board-geometry.js`, `format.js`) and prints **Line (`line %`)**, **Branch (`branch %`)**, and **Function (`funcs %`)** tables directly in the terminal (no `coverage/` HTML directory is emitted unless a `--test-reporter=lcov` flag is explicitly added).

### Verified Coverage Results (Actual Execution)

| File | Line % | Branch % | Funcs % |
| --- | --- | --- | --- |
| `src/constants/board.constants.js` | `100.00%` | `100.00%` | `100.00%` |
| `src/middleware/auth.middleware.js` | `100.00%` | `93.75%` | `100.00%` |
| `src/utils/board-geometry.js` | `100.00%` | `93.02%` | `100.00%` |
| `src/utils/crypto.js` | `100.00%` | `91.67%` | `100.00%` |
| `src/utils/format.js` | `100.00%` | `100.00%` | `100.00%` |
| `src/utils/validation.js` | `100.00%` | `94.94%` | `100.00%` |
| **All covered files** | **`100.00%`** | **`93.77%`** | **`100.00%`** |

---

## 6. Mocking and Test Data

`tests/setup/test-setup.js` provides two isolation utilities:
1. **`setMockPoolHandlers({ execute, query, getConnection })`:** Uses Node's `registerHooks` loader to intercept `src/database/pool.js` so `requireAuth()` and `requireBoardRole()` run without touching MySQL.
2. **`loadBrowserScript(relativePath, globals)`:** Reads client files such as `public/js/core/api.js` or `public/js/core/undo.js` into a fresh `node:vm` sandbox with fake `sessionStorage`, `fetch`, and keyboard DOM nodes.

> Production or local MySQL data is never modified during `npm test`, `npm run test:qa`, or `npm run test:coverage`.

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
3. Execute `node --test tests/unit/validation.test.js` and verify `pass` increases with `fail 0`.

---

## 8. Troubleshooting Common Issues

| Problem | Cause | Fix |
| --- | --- | --- |
| `Unknown option --experimental-test-coverage` | Node.js older than 20 | Upgrade to Node.js `22+` (`node -v`) |
| `Cannot find package 'dotenv'` | Missing dependencies | Run `npm install` in `acio-hackathon-mirro` |
| `ERR_MODULE_NOT_FOUND` in test import | Incorrect relative path after refactor | Verify imports target `../../src/...` and always include `.js` extension |
| Cross-realm `deepEqual` mismatch on `node:vm` objects | Objects created inside `vm` use a separate `Object` prototype | Normalize via `JSON.parse(JSON.stringify(val))` before `assert.deepEqual` |
| `npm run test:api` fails with `ECONNREFUSED` or `403` | Server not running or `ENABLE_EVAL_HOOKS` is `false` | Start `npm start` with `ENABLE_EVAL_HOOKS=true` in `.env` and MySQL running |

---

## 9. Test Execution Summary (Actual Latest Run)

- **Unified command:** `npm test` (`tests/run-all.mjs`) executes all 4 sets (`85` total items across Sets 1–4) and saves `tests/reports/test-report.html` and `tests/reports/test-report.md`.
- **Offline checks passed:** **76 / 76** (`21` in `unit.test.js` + `55` across `tests/unit/*` and `tests/integration/database.test.js`)
- **Failed / Skipped:** **0** failed, **9** Set 4 live API/RBAC groups auto-skipped offline *(automatically run when Express + MySQL + `ENABLE_EVAL_HOOKS=true` are active)*
- **Coverage:** **100.00% line**, **93.77% branch**, **100.00% function** across covered `src/` modules.

---

## 10. Continuous Testing Recommendations

> **Note:** No CI/CD workflow (`.github/workflows/`) is configured in the repository at this time.

Recommended next steps:
1. Run `npm run test:qa` locally before every commit.
2. Add a GitHub Actions workflow on pull requests that executes `npm test`, `npm run test:coverage`, and spins up a MySQL 8 service container to run `npm run test:api` with `ENABLE_EVAL_HOOKS=true`.
