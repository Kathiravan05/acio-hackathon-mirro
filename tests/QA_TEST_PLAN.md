# Mirro — QA Test Plan, Test Case Matrix & Final QA Report

## 1. Project Analysis Summary

- **Application:** Mirro — Collaborative Whiteboard (M1 + M2)
- **Frontend:** Plain HTML5, CSS3, Vanilla JavaScript (Canvas 2D engine)
  - Pages: `login.html`, `signup.html`, `dashboard.html`, `board.html`, `share.html`
  - Modules: `public/js/core/` (`api.js`, `undo.js`), `public/js/components/` (`confirm.js`, `share.js`, `logs.js`), `public/js/pages/dashboard.js`, and `public/js/board/` (`state.js`, `geometry.js`, `renderer.js`, `hit-testing.js`, `api-sync.js`, `layers-stack.js`, `editor.js`, `interactions.js`, `init.js`)
- **Backend:** Node.js (ESM `"type": "module"`) + Express 5 (`server.js`, `src/app.js`, `src/config/`, `src/constants/`, `src/database/`, `src/middleware/`, `src/utils/`, and 9 `src/modules/*`)
- **Database:** MySQL 8+ / MariaDB (`mysql2/promise`, `connectionLimit: 5`, `utf8mb4`)
  - Tables (11): `users`, `sessions`, `workspaces`, `workspace_members`, `boards`, `board_members`, `board_objects`, `templates`, `share_links`, `activity_logs`, `user_audit_logs`
  - Zero `ALTER TABLE` statements in `sql/schema.sql`; all 11 tables and M2 columns are defined directly in `sql/schema.sql`.
- **Auth & RBAC:** Salted `scrypt` password hashing (`crypto.timingSafeEqual`), SHA-256 hashed 256-bit Bearer sessions, per-board RBAC (`owner > editor > commenter > viewer`), env-gated eval hook (`ENABLE_EVAL_HOOKS`).
- **API Endpoints (23 routes):**
  - Health & HTML: `GET /api/health`, `GET /`, `/login`, `/signup`, `/dashboard`, `/board/:boardId`, `/share/:token`
  - Auth: `POST /api/auth/register` & `/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
  - Workspaces: `GET /api/workspaces`, `POST /api/workspaces`, `PATCH /api/workspaces/:workspaceId`, `DELETE /api/workspaces/:workspaceId`
  - Templates: `GET /api/templates`
  - Boards: `GET /api/boards`, `POST /api/boards`, `PATCH /api/boards/:boardId`, `PATCH /api/boards/:boardId/background`, `DELETE /api/boards/:boardId`
  - Objects: `GET /api/boards/:boardId/objects`, `POST /api/boards/:boardId/objects`, `POST /api/boards/:boardId/objects/batch`, `PATCH /api/boards/:boardId/objects/:id`, `DELETE /api/boards/:boardId/objects/:id`
  - Sharing: `GET /api/boards/:boardId/access`, `POST /api/boards/:boardId/members`, `DELETE /api/boards/:boardId/members/:userId`, `POST /api/boards/:boardId/share-links`, `DELETE /api/boards/:boardId/share-links/:token`, `GET /api/share/:token`, `POST /api/share/:token/join`
  - Logs & Eval: `GET /api/boards/:boardId/logs`, `GET /api/audit-logs`, `POST /api/eval/session`

## 2. Testing Tooling Rationale

Mirro is a **zero-build, low-memory ESM app** (target: 256 MB RAM) with only 3 runtime dependencies (`dotenv`, `express`, `mysql2`). Installing Jest + Babel + jsdom would add unnecessary bloat. Instead, the QA suite uses **Node 22's built-in test runner (`node:test`), `node:assert/strict`, `node:vm`, `module.registerHooks`, and `--experimental-test-coverage`** — zero extra packages, native `describe()`/`test()`, full middleware DB mocking, browser-module sandboxing, and real line/branch/function coverage.

### Test Suite Layout
- `tests/run-all.mjs` — unified 4-set runner (`npm test` / `npm run test:all`) + plain-English terminal/HTML/Markdown report generator (`tests/reports/test-report.html`, `tests/reports/test-report.md`)
- `tests/json-reporter.mjs` — structured NDJSON `node --test` reporter
- `tests/setup/test-setup.js` — mock Express `req`/`res`/`next`, mock MySQL pool loader, `node:vm` browser loader
- `tests/unit/auth.test.js` — `TC_AUTH_001`..`014`
- `tests/unit/validation.test.js` — `TC_VAL_001`..`012`
- `tests/unit/business-logic.test.js` — `TC_BL_001`..`013`
- `tests/unit/client-modules.test.js` — `TC_CLIENT_001`..`008`
- `tests/integration/database.test.js` — `TC_DB_001`..`008`
- `tests/api-rbac.test.js` — live HTTP + MySQL + 4-role eval RBAC suite (`npm run test:api`, also auto-run inside `npm test` when live server is ready)
- `tests/unit.test.js` — quick smoke suite (`npm run test:smoke`, 21/21 passing)

## 3. Executed Test Case Matrix

| ID | Module | Scenario | Description | Preconditions | Test Input | Expected Result | Actual Result | Status | Priority |
|---|---|---|---|---|---|---|---|---|---|
| TC_AUTH_001 | Auth | Positive | Salted scrypt hashing & verification | Node crypto | `MirroPass!2026` (x2) | Unique 161-char hashes; `verifyPassword` true | Unique salted hashes, len=161, matched=true | PASS | High |
| TC_AUTH_002 | Auth | Negative/Boundary | Reject wrong/malformed/empty/null hashes | Valid hash | wrong, `no-colon-hash`, `abc:deadbeef`, `""`, `null` | All return `false` | All returned `false` | PASS | High |
| TC_AUTH_003 | Auth | Positive/Boundary | Session token entropy & SHA-256 digest | Node crypto | `makeToken()`, `hashToken()` | Unique >=40 chars; 64-hex deterministic hash | len>=40, unique, hashLen=64 | PASS | High |
| TC_AUTH_004 | Auth | Boundary/Security | Parse Authorization Bearer header | None | valid, mixed-case, `Basic`, empty, `undefined` | Token returned only for valid Bearer | Matched expected map | PASS | Medium |
| TC_AUTH_005 | RBAC | Security | Enforce role hierarchy matrix | None | 10 role/minRole pairs incl. invalid strings | Strict `owner > editor > commenter > viewer` | Exact match on all 10 pairs | PASS | High |
| TC_AUTH_006 | RBAC | Security | Block owner escalation in share roles | None | `ALLOWED_SHARE_ROLES.has(...)` | `owner=false`, others `true` | `[editor, commenter, viewer]` only | PASS | High |
| TC_AUTH_007 | Middleware | Negative | `requireAuth` missing header | Mock pool | `{ headers: {} }` | `401 Authentication required`, no `next()` | `401 Authentication required` | PASS | High |
| TC_AUTH_008 | Middleware | Negative | `requireAuth` unknown & expired sessions | Mock pool | Unknown token & past `expires_at` | `401`, no `next()` | Both returned `401` | PASS | High |
| TC_AUTH_009 | Middleware | Positive | `requireAuth` valid session | Mock pool | Valid Bearer token | Queries SHA-256 hash, sets `req.user`, calls `next()` | `next=true`, hashed query verified | PASS | High |
| TC_AUTH_010 | Middleware | Negative | `requireAuth` DB error | Mock pool throws | DB connection lost | `500 Auth check failed`, no `next()` | `500 Auth check failed` | PASS | High |
| TC_AUTH_011 | Middleware | Security | `requireBoardRole` non-member | Mock pool empty | Outsider userId | `403 No access to this board` | `403 No access to this board` | PASS | High |
| TC_AUTH_012 | Middleware | Security | `requireBoardRole` insufficient role | Mock pool `commenter` | `minRole='editor'` | `403 Requires editor role` | `403 Requires editor role (yours is commenter)` | PASS | High |
| TC_AUTH_013 | Middleware | Positive | `requireBoardRole` owner passes editor check | Mock pool `owner` | `minRole='editor'` | Calls `next()`, sets `req.boardRole='owner'` | `next=true`, `boardRole='owner'` | PASS | High |
| TC_AUTH_014 | Middleware | Negative | `requireBoardRole` DB failure | Mock pool throws | Query timeout | `500 Permission check failed` | `500 Permission check failed` | PASS | High |
| TC_VAL_001 | Validation | Positive/Negative | `ALLOWED_TYPES` allowlist | None | 7 M2 types + `script`, `__proto__`, `""` | 7 valid, 3 rejected | 7/7 valid, 3 rejected | PASS | High |
| TC_VAL_002 | Validation | Positive/Negative | `ALLOWED_FONTS` & `normalizeFontFamily` | None | `SERIF`, `  mono  `, `comic-sans`, `""`, `null` | Lowercase valid or `'sans'` | Exact match | PASS | Medium |
| TC_VAL_003 | Validation | Positive | `DEFAULT_OBJECT_STYLE` completeness | None | All 7 M2 types | All required style/align/zIndex keys exist | 7/7 complete | PASS | High |
| TC_VAL_004 | Validation | Boundary | `clampCoord` extremes & non-finite | None | `-450`, `123.7`, `±999999`, `'NaN'`, `Infinity` | Rounded & clamped `[-100000, 100000]` | Exact match | PASS | Medium |
| TC_VAL_005 | Validation | Boundary | `clampObjectSize` shapes & connectors | None | Min/max shapes, signed/zero/NaN connectors | Clamped shapes; signed connectors kept | Exact match | PASS | High |
| TC_VAL_006 | Validation | Boundary | `normalizeRotation` wrapping | None | `0`, `360`, `-45`, `405.4`, `-721`, `'bad'` | `[0, 0, 315, 45, 359, 0]` | `[0, 0, 315, 45, 359, 0]` | PASS | Medium |
| TC_VAL_007 | Validation | Boundary | `clampFontSize` & `stepFontSize` | None | Auto(0), extremes, +/- steps per type | `0` or clamped `10..96` | Exact match | PASS | Medium |
| TC_VAL_008 | Security | Security | Color sanitization against XSS/CSS injection | None | Valid hex + `javascript:alert(1)` + CSS injection | Rejects unsafe values cleanly | Unsafe strings rejected | PASS | High |
| TC_VAL_009 | Validation | Positive/Negative | `normalizeTextAlign` & `normalizeTextVAlign` | None | Valid, uppercase, empty, `justify`/`baseline`, `null` | Valid lowercase or fallback/`""` | Exact match | PASS | High |
| TC_VAL_010 | Validation | Boundary | `toBool` MySQL TINYINT conversion | None | `true/1/'1'/'true'` & falsy values | Strict JS boolean | Exact match | PASS | Medium |
| TC_VAL_011 | Validation | Boundary | `normalizeZIndex` clamping | None | `5.7`, `'bad'`, `±99999999` | `[6, 3, 1000000, -1000000]` | `[6, 3, 1000000, -1000000]` | PASS | Medium |
| TC_VAL_012 | Validation | Boundary | `parseJsonArray` MySQL/MariaDB JSON | None | Array, JSON string, object, bad JSON, null, number | Array or `[]` | Exact match | PASS | Medium |
| TC_BL_001 | Business Logic | Positive | `makeId` uniqueness & format | None | `makeId('b')` x2 | Matches `^b_[a-f0-9]{12}$`, unique | Passed | PASS | Medium |
| TC_BL_002 | Business Logic | Positive | `formatUntitledBoardName` | Fixed Date | `2026-12-22T06:39:00` | Starts with `Untitled - Dec 22, 2026 ` | Passed | PASS | Low |
| TC_BL_003 | Business Logic | Boundary | `shortSnippet` collapse & truncate | None | Spaces/newlines, empty, 50-char, short | Collapsed & truncated with `…` | Exact match | PASS | Low |
| TC_BL_004 | Bounds | Functional | `getObjectBounds` normal/connector/rotated | None | Rect, negative connector, 90° rect, rotated connector | Correct AABB bounds | Exact match | PASS | High |
| TC_BL_005 | Layers | Functional | `getLayerTier` tier mapping | None | Frame, connector, rect, sticky, text | `frame`, `connector`, `shape` | Exact match | PASS | High |
| TC_BL_006 | Layers | Boundary/Negative | `computeLayerOrder` empty/invalid | None | `[]`, `'diagonal'`, `null` | Returns `[]` | All returned `[]` | PASS | High |
| TC_BL_007 | Layers | Functional | `computeLayerOrder` all 4 actions & multi-select | None | Legacy all-0 + ordered stack | Exact zIndex deltas & boundary no-ops | Exact match | PASS | High |
| TC_BL_008 | Mirror | Functional | Standalone connector mirror X & Y | None | `{ x:100, y:120, w:200, h:40 }` | Reverses start/end delta | Exact match | PASS | High |
| TC_BL_009 | Mirror | Functional | Frame + children mirror & double-mirror round-trip | None | Frame w/ rect, rotated sticky, connector | Exact X/Y flip, lossless round-trip, no double-flip | Exact match | PASS | High |
| TC_BL_010 | Mirror | Functional/Boundary | Rotated frame containment & invalid axis | None | 45° frame + child + axis `'z'` | Invalid axis `[]`; rotated child mirrored | Exact match | PASS | Medium |
| TC_BL_011 | Layers | Functional | `getObjectsInFrontToBackOrder` | None | Mixed types & zIndex | `arrow > txt > big > small > fr` | Exact match | PASS | High |
| TC_BL_012 | Hidden Objects | Functional | `findHiddenObjectIds` & `findHiddenObjectGroups` | None | Buried shapes, clear text, opaque text bg | Groups under `txtBg`: `['small', 'tiny']` | Exact match | PASS | High |
| TC_BL_013 | Hidden Objects | Functional | Bring-to-front clears hidden status | None | `small.zIndex=5 > big.zIndex=1` | Empty hidden set & groups | `hiddenCount=0` | PASS | Medium |
| TC_CLIENT_001 | undo.js | Positive | Push -> undo -> redo state transitions | `node:vm` | Single action | Value & `canUndo`/`canRedo` toggle | Exact match | PASS | High |
| TC_CLIENT_002 | undo.js | Boundary | `maxSteps` cap & redo invalidation | `node:vm` | `maxSteps=2`, 3 pushes | Only last 2 undone; redo cleared | `['u3','u2']` | PASS | Medium |
| TC_CLIENT_003 | undo.js | Negative | Undo failure rollback | `node:vm` | Action throwing `Network offline` | Rejects & preserves action on stack | `canUndo=true, canRedo=false` | PASS | High |
| TC_CLIENT_004 | undo.js | Functional | Keyboard shortcuts ignore INPUT/TEXTAREA | `node:vm` | `Ctrl+Z`, `Ctrl+Y` | Ignored in textarea; active on canvas | `['undo','redo']` | PASS | Medium |
| TC_CLIENT_005 | api.js | Positive | Token storage lifecycle | `node:vm` | set/get/clear | `null -> tok_abc -> null` | Exact match | PASS | High |
| TC_CLIENT_006 | api.js | Positive | Injects Bearer & Content-Type headers | `node:vm` | Logged-in GET | Sends `Authorization: Bearer ...` | Verified | PASS | High |
| TC_CLIENT_007 | api.js | Negative | Non-OK HTTP throws Error with `.status` | `node:vm` | `403 { error }` | Error status=403 & server message | Exact match | PASS | Medium |
| TC_CLIENT_008 | api.js | Boundary | Non-JSON error body fallback | `node:vm` | `502` invalid JSON | Error status=502 & fallback text | `Request failed (502)` | PASS | Low |
| TC_DB_001 | Database | Positive | All 11 tables in `sql/schema.sql` | File read | Regex table check | All 11 `CREATE TABLE IF NOT EXISTS` present | 11/11 present | PASS | High |
| TC_DB_002 | Database | Functional | Zero `ALTER TABLE` in `sql/schema.sql` | File read | Regex check | `false` | `false` | PASS | Medium |
| TC_DB_003 | Database | Functional | All M2 columns defined inline | File read | `boards` & `board_objects` cols | All 13 cols present | Verified | PASS | High |
| TC_DB_004 | Database | Functional | Foreign keys & delete policies | File read | FK scan | >=12 FKs, CASCADE/SET NULL verified | Verified | PASS | High |
| TC_DB_005 | Database | Positive | Seeded templates valid JSON & types | File read | 3 starter templates | Valid JSON arrays, allowed types | 3 templates valid | PASS | Medium |
| TC_DB_006 | Security | Security | DB pool config & no hardcoded secret | File read | `src/config/env.js` & `src/database/pool.js` | Env vars, `utf8mb4`, `connectionLimit: 5` | Verified | PASS | High |
| TC_DB_007 | Security | Security | Eval hook env-gated | File read | `src/modules/eval/eval.*` | `403` unless `ENABLE_EVAL_HOOKS === 'true'` | Verified | PASS | High |
| TC_DB_008 | Security | Security | No raw `req.*` SQL string interpolation | File read | `src/**/*.js` | Zero `${req.(body\|params\|query)` in SQL | `false` | PASS | High |
| TC_API_001..009 | Live API | E2E/RBAC | `tests/api-rbac.test.js` (9 groups) | Live MySQL + `ENABLE_EVAL_HOOKS=true` | Run `npm run test:api` locally | All M1/M2 endpoints + 4-role RBAC pass | Not executed in sandbox (no MySQL daemon) | BLOCKED | High |

## 4. Final QA Report (Executed Results)

- **Project Modules Analyzed:** 11 DB tables, 9 modular backend domains (`src/`), 23 routes, 5 HTML pages, 16 modular frontend JS files (`public/js/`)
- **Total Automated Checks Orchestrated by `npm test`:** **85** (`21` smoke + `47` unit/client + `8` DB/security + `9` live API/RBAC groups), with plain-English reports saved to `tests/reports/test-report.html` and `tests/reports/test-report.md`
- **Passed (executed offline):** **76** (`55/55` in `npm run test:qa` + `21/21` in `npm run test:smoke`)
- **Failed:** **0** *(3 initial test-assertion failures fixed during QA validation: `TC_BL_012` expected order, `TC_CLIENT_001` & `TC_CLIENT_003` cross-realm `node:vm` prototype comparison — zero production code changed)*
- **Skipped offline (environment):** **9** live API/RBAC subtests (`tests/api-rbac.test.js` requires a running MySQL instance with `ENABLE_EVAL_HOOKS=true` on the user's machine)
- **Code Coverage (Node 22 `--experimental-test-coverage`):**
  - `src/constants/board.constants.js`: **100.00% line**, **100.00% branch**, **100.00% function**
  - `src/middleware/auth.middleware.js`: **100.00% line**, **93.75% branch**, **100.00% function**
  - `src/utils/board-geometry.js`: **100.00% line**, **93.02% branch**, **100.00% function**
  - `src/utils/crypto.js`: **100.00% line**, **91.67% branch**, **100.00% function**
  - `src/utils/format.js`: **100.00% line**, **100.00% branch**, **100.00% function**
  - `src/utils/validation.js`: **100.00% line**, **94.94% branch**, **100.00% function**
  - **Combined (`src/` covered units):** **100.00% line**, **93.77% branch**, **100.00% function**

### Defects Identified During Code Review
1. **Fixed (Medium) — `POST /api/boards` template sizing (`src/modules/boards/board.service.js`):** Replaced hardcoded `min 140×110` clamp with `clampObjectSize(type, obj.w, obj.h)` so future `text`, `halfcircle`, and reverse-delta `connector` templates keep accurate dimensions.
2. **Fixed (Medium) — `POST /api/boards/:boardId/objects/batch` validation (`src/modules/objects/object.validation.js`):** Now rejects invalid `type`, `fontFamily`, `textAlign`, and `textVAlign` with `400` before opening a DB transaction (matching `POST` and `PATCH`), with assertions added to `tests/api-rbac.test.js`.
3. **Low — `POST /api/auth/register` email check (`src/modules/authentication/auth.validation.js`):** Uses `!email.includes('@')` only, allowing incomplete strings like `a@` or `@b`.
4. **Low — `POST /api/boards/:boardId/share-links` negative `expiresInDays` (`src/modules/sharing/share.service.js`):** Clamps negative values to `1` day instead of returning `400`.
5. **Low — `PATCH /api/boards/:boardId/objects/:id` color fallback (`src/modules/objects/object.service.js`):** Invalid hex values silently fall back to the previous color (`200 OK`), unlike `PATCH /background` which returns `400`.
6. **Low — `DELETE /api/boards/:boardId/objects/:id` log label (`src/modules/objects/object.service.js`):** Formats `halfcircle` without a space, whereas `POST`/`PATCH` format it as `half circle`.

### Recommendations
1. Run `npm test` locally (and optionally with temporary `ENABLE_EVAL_HOOKS=true` + running MySQL server to include Set 4) before tagging `m2` or adding M3 WebSocket/CRDT sync.
2. Add lightweight service-level unit tests with mocked models for `src/modules/*/*.service.js` in M3 to extend coverage beyond core helpers and middleware.
3. Keep `ENABLE_EVAL_HOOKS=false` in production and add a basic rate limiter on `/api/auth/login` and `/api/auth/register`.
