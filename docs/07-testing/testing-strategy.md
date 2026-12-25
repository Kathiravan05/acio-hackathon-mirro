# Mirro — Testing Strategy

Overview of Mirro's test pyramid, tooling choices, mocking architecture, coverage goals, and QA execution results.

---

## 1. Testing Framework Choice & Rationale

Mirro is an ESM zero-build application sized for **256 MB RAM** cloud hosting with only three runtime packages (`dotenv`, `express`, `mysql2`). Adding Jest, Babel, and jsdom would inflate install weight and duplicate capabilities already built into **Node.js 22**:

- **Runner:** Node 22 built-in `node:test` (`describe`, `test`, `beforeEach`)
- **Assertions:** `node:assert/strict`
- **Module Mocking:** `node:module` `registerHooks` (intercepts MySQL `pool.js` cleanly for ESM middleware tests)
- **Browser Sandbox:** `node:vm` (executes client `public/js/core/*.js` modules in an isolated `window`/`sessionStorage`/`fetch` context)
- **Coverage:** Built-in `node --test --experimental-test-coverage`

---

## 2. Test Pyramid & Directory Structure

```text
tests/
├── setup/
│   └── test-setup.js              # Mock Express req/res/next, pool loader hook, node:vm loader
├── unit/
│   ├── auth.test.js               # TC_AUTH_001..014 (crypto, RBAC rank, requireAuth, requireBoardRole)
│   ├── validation.test.js         # TC_VAL_001..012 (types, fonts, clamping, hex XSS defense, JSON)
│   ├── business-logic.test.js     # TC_BL_001..013 (IDs, bounds, layers, frame mirrors, hidden objects)
│   └── client-modules.test.js     # TC_CLIENT_001..008 (public/js/core/undo.js + public/js/core/api.js)
├── integration/
│   └── database.test.js           # TC_DB_001..008 (schema.sql, FKs, templates, pool, eval gate, SQLi audit)
├── reports/
│   ├── test-report.html           # Auto-generated plain-English HTML report (npm test)
│   └── test-report.md             # Auto-generated plain-English Markdown report (npm test)
├── run-all.mjs                    # Unified 4-set runner + coverage + report generator (npm test)
├── json-reporter.mjs              # NDJSON reporter for clean terminal & report rendering
├── unit.test.js                   # Quick 21-test helper smoke suite (npm run test:smoke)
├── api-rbac.test.js               # Live HTTP + MySQL + 4-role RBAC E2E suite (npm run test:api)
└── QA_TEST_PLAN.md                # Full test case matrix, defect log & QA sign-off report
```

### Strategy by Layer
1. **Unit Testing (`tests/unit/`):** Tests deterministic business rules (`src/utils/*`, `src/constants/*`), auth/RBAC middleware (`src/middleware/auth.middleware.js`) with mocked MySQL responses, and pure frontend helpers (`public/js/core/api.js`, `undo.js`) in `node:vm`.
2. **Integration & Contract Auditing (`tests/integration/`):** Validates `sql/schema.sql` against runtime expectations (all 11 tables, zero `ALTER TABLE`, foreign key rules, valid seed JSON) and statically audits `src/**/*.js` for parameterized SQL and env-gated eval hooks.
3. **End-to-End API & RBAC Testing (`tests/api-rbac.test.js`):** Provisions 4 real role sessions (`owner`, `editor`, `commenter`, `viewer`) via `POST /api/eval/session` against a live Express + MySQL instance and exercises positive and negative flows for all M1 & M2 endpoints.

---

## 3. Naming & Test Case Standards

Every automated QA test follows `<TC>_<AREA>_<NNN>`:
- `TC_AUTH_*`: Password hashing, tokens, Bearer parsing, RBAC hierarchy, Express middleware
- `TC_VAL_*`: Allowlists, coordinate/size/rotation/font/z-index sanitization, CSS/XSS color guards
- `TC_BL_*`: IDs, untitled naming, AABB bounds, layer ordering, atomic frame mirrors, hidden-object grouping
- `TC_CLIENT_*`: Browser `UndoManager` and `apiRequest` client helpers
- `TC_DB_*`: Schema contract, seed templates, pool config, security audits
- `TC_API_*`: Live multi-role API + MySQL flows

---

## 4. Mocking & Test Data Isolation

- **Database Isolation:** Unit and middleware tests never connect to production or local MySQL. `tests/setup/test-setup.js` installs a Node ESM loader hook redirecting `src/database/pool.js` queries to a per-test mock queue (`setMockPoolHandlers`).
- **Browser API Isolation:** Frontend tests execute inside fresh `node:vm` contexts with synthetic `sessionStorage`, `fetch`, and keyboard DOM targets.
- **Live API Isolation:** `tests/api-rbac.test.js` creates uniquely prefixed temporary users (`u_*`) and boards (`b_*`) only when `ENABLE_EVAL_HOOKS=true`.

---

## 5. Coverage & Execution Summary

Latest verified execution on the refactored codebase:
- `npm test` (`npm run test:all`): **76 / 76 offline checks PASS** (`21` Set 1 + `47` Set 2 + `8` Set 3), with Set 4 (`9` live MySQL/RBAC feature groups) auto-executed when the local server + `ENABLE_EVAL_HOOKS=true` are active or cleanly marked `Skipped` offline; generates `tests/reports/test-report.html` and `tests/reports/test-report.md`.
- `npm run test:smoke`: **21 / 21 PASS**
- `npm run test:qa`: **55 / 55 PASS**
- `npm run test:coverage` (covered `src/` modules):
  - **Line coverage:** **100.00%**
  - **Branch coverage:** **93.77%**
  - **Function coverage:** **100.00%**
- `npm run test:api`: Syntax-verified (`node --check`), requires a running MySQL 8/MariaDB server with `ENABLE_EVAL_HOOKS=true` to execute live.

See [Unit Testing Execution Guide](./unit-testing-guide.md) for step-by-step commands, troubleshooting, and examples for adding new tests.
