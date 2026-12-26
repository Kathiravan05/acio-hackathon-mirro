# Mirro — Testing Strategy

Overview of Mirro's test pyramid, tooling choices, mocking architecture, coverage goals, and QA execution results.

---

## 1. Testing Framework Choice & Rationale

Mirro is an ESM zero-build application sized for **256 MB RAM** cloud hosting with five runtime packages (`dotenv`, `express`, `mysql2`, `ws`, `yjs`). Adding Jest, Babel, and jsdom would inflate install weight and duplicate capabilities already built into **Node.js 22**:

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
│   ├── auth.test.js               # TC_AUTH_001..015 (crypto, RBAC rank, requireAuth, requireBoardRole)
│   ├── validation.test.js         # TC_VAL_001..012 (types, fonts, clamping, hex XSS defense, JSON)
│   ├── business-logic.test.js     # TC_BL_001..014 (IDs, bounds, layers, frame mirrors, hidden objects)
│   ├── client-modules.test.js     # TC_CLIENT_001..009 (public/js/core/undo.js + public/js/core/api.js + editor)
│   ├── realtime-gateway.test.js   # TC_WS_001..010 (WS path/token auth, 401/403/404/503, frames, sync-request, multi-tab 4003)
│   ├── realtime-crdt.test.js      # TC_CRDT_001..011 + TC_SHARE_001 (sanitizer, room, merge, RBAC, DB flush, share links, 12-editor stress, activity logs, pre-eviction retry)
│   ├── realtime-client.test.js    # TC_CLIENT_RT_001..010 (yjs.min.js sync, clock/undo, offline queue, corrupt/quota/multi-board, conflict convergence, live access)
│   ├── realtime-presence.test.js  # TC_PRES_001..007 (presence sanitizer, WS cursor/selection/drag relay, badges, expiry)
│   ├── services.test.js           # TC_SVC_001..006 (errorMiddleware, auth/workspace/board/object/eval services)
│   ├── canvas-modules.test.js     # TC_CANVAS_001..005 (geometry.js, hit-testing.js, layers-stack.js)
│   └── history-m4.test.js         # TC_M4_001..009 (snapshots, auto/manual compaction, versions, restore + clock continuity, RBAC, UI XSS, 2,000-obj benchmark)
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
1. **Unit Testing (`tests/unit/`):** Tests deterministic business rules (`src/utils/*`, `src/constants/*`), auth/RBAC middleware (`src/middleware/auth.middleware.js`) with mocked MySQL responses, pure frontend helpers (`public/js/core/api.js`, `undo.js`), and M3 realtime modules (`realtime-gateway`, `realtime-crdt`, `realtime-client`, `realtime-presence`) via ephemeral loopback WebSockets and `node:vm`.
2. **Integration & Contract Auditing (`tests/integration/`):** Validates `sql/schema.sql` against runtime expectations (all 14 tables, `idx_objects_board_z`, zero `ALTER TABLE`, foreign key rules, valid seed JSON) and statically audits `src/**/*.js` for parameterized SQL and env-gated eval hooks.
3. **End-to-End API & RBAC Testing (`tests/api-rbac.test.js`):** Provisions 4 real role sessions (`owner`, `editor`, `commenter`, `viewer`) via `POST /api/eval/session` against a live Express + MySQL instance and exercises positive and negative flows for REST endpoints.

---

## 3. Naming & Test Case Standards

Every automated QA test follows `<TC>_<AREA>_<NNN>`:
- `TC_AUTH_*`: Password hashing, tokens, Bearer parsing, RBAC hierarchy, Express middleware
- `TC_VAL_*`: Allowlists, coordinate/size/rotation/font/z-index sanitization, CSS/XSS color guards
- `TC_BL_*`: IDs, untitled naming, AABB bounds, layer ordering, atomic frame mirrors, hidden-object grouping
- `TC_CLIENT_*`: Browser `UndoManager`, `apiRequest` client helpers, and selection/inline-editor dismissal
- `TC_WS_*`: WebSocket upgrade auth, RBAC rejections (`401`/`403`/`404`), keepalive, and room cleanup
- `TC_CRDT_*`: Yjs sanitizer, lazy room seeding/eviction, concurrent merges, CRDT RBAC, live role changes/revocation, MySQL flush, realtime activity logging, and REST bridge
- `TC_SHARE_*`: Share-link role updates and live room access notifications
- `TC_CLIENT_RT_*`: Browser `yjs.min.js` + `realtime-sync.js` sync, clock-gap & per-user undo isolation, offline queue, atomic batches, and live access handling
- `TC_PRES_*`: Presence cursor/tool/object-selection/live-drag sanitization, WS presence relay, Canvas badges, multi-tab avatar deduplication, and stale cursor expiry
- `TC_SVC_*`: Error middleware and backend business services (`auth`, `workspace`, `board`, `object`, `eval`)
- `TC_CANVAS_*`: Frontend canvas geometry, hit-testing, layer tier sorting, and hidden-object detection
- `TC_M4_*`: M4 snapshot fast-path replay, incremental update compaction, version history/pruning, reversible restore, and 2,000-object benchmark
- `TC_DB_*`: Schema contract, seed templates, pool config, security audits
- `TC_API_*`: Live multi-role API + MySQL flows

---

## 4. Mocking & Test Data Isolation

- **Database Isolation:** Unit and middleware tests never connect to production or local MySQL. `tests/setup/test-setup.js` installs a Node ESM loader hook redirecting `src/database/pool.js` queries to a per-test mock queue (`setMockPoolHandlers`).
- **Browser API Isolation:** Frontend tests execute inside fresh `node:vm` contexts with synthetic `sessionStorage`, `fetch`, and keyboard DOM targets.
- **Live API Isolation:** `tests/api-rbac.test.js` creates uniquely prefixed temporary users (`u_*`) and boards (`b_*`) only when `ENABLE_EVAL_HOOKS=true`.

---

## 5. Coverage & Execution Summary

Latest verified offline execution (`npm test`):
- **Offline Checks:** **138 / 138 PASS** (`21` Set 1 + `109` Set 2 + `8` Set 3)
- **Live API & RBAC Suite (Set 4):** **9 feature groups** (runs automatically when Express + MySQL + `ENABLE_EVAL_HOOKS=true` are active; cleanly skipped offline)
- **Saved Reports:** Generated by `npm test` (`tests/reports/test-report.html` and `tests/reports/test-report.md`) across all **147** checks.
- **Core Module Code Coverage (9 covered files):**
  - **Line coverage:** **100.00%**
  - **Branch coverage:** **98.27%**
  - **Function coverage:** **100.00%**

See [Unit Testing Execution Guide](./unit-testing-guide.md) for step-by-step commands, troubleshooting, and examples for adding new tests.
