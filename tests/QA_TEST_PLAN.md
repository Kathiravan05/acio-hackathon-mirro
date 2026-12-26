# Mirro — QA Test Plan, Test Case Matrix & Final QA Report

## 1. Project Analysis Summary

- **Application:** Mirro — Collaborative Whiteboard (M1 + M2 + M3)
- **Frontend:** Plain HTML5, CSS3, Vanilla JavaScript (Canvas 2D engine + self-hosted `public/js/vendor/yjs.min.js`)
  - Pages: `login.html`, `signup.html`, `dashboard.html`, `board.html`, `share.html`
  - Modules: `public/js/core/` (`api.js`, `undo.js`), `public/js/components/` (`confirm.js`, `share.js`, `logs.js`), `public/js/pages/dashboard.js`, and 11 `public/js/board/` modules (`state.js`, `geometry.js`, `renderer.js`, `hit-testing.js`, `realtime-sync.js`, `presence.js`, `api-sync.js`, `layers-stack.js`, `editor.js`, `interactions.js`, `init.js`)
- **Backend:** Node.js (ESM `"type": "module"`) + Express 5 (`server.js`, `src/app.js`, `src/config/`, `src/constants/`, `src/database/`, `src/middleware/`, `src/utils/`, and 10 `src/modules/*` including `realtime`)
- **Database:** MySQL 8+ / MariaDB (`mysql2/promise`, `connectionLimit: 5`, `utf8mb4`)
  - Tables (11): `users`, `sessions`, `workspaces`, `workspace_members`, `boards`, `board_members`, `board_objects`, `templates`, `share_links`, `activity_logs`, `user_audit_logs`
  - Zero `ALTER TABLE` statements in `sql/schema.sql`; all 11 tables and M2 columns are defined directly in `sql/schema.sql`.
- **Auth & RBAC:** Salted `scrypt` password hashing (`crypto.timingSafeEqual`), SHA-256 hashed 256-bit Bearer sessions, per-board RBAC (`owner > editor > commenter > viewer`), env-gated eval hook (`ENABLE_EVAL_HOOKS`).
- **API & WebSocket Endpoints:**
  - Health & HTML: `GET /api/health`, `GET /`, `/login`, `/signup`, `/dashboard`, `/board/:boardId`, `/share/:token`
  - Auth: `POST /api/auth/register` & `/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
  - Workspaces: `GET /api/workspaces`, `POST /api/workspaces`, `PATCH /api/workspaces/:workspaceId`, `DELETE /api/workspaces/:workspaceId`
  - Templates: `GET /api/templates`
  - Boards: `GET /api/boards`, `POST /api/boards`, `PATCH /api/boards/:boardId`, `PATCH /api/boards/:boardId/background`, `DELETE /api/boards/:boardId`
  - Objects: `GET /api/boards/:boardId/objects`, `POST /api/boards/:boardId/objects`, `POST /api/boards/:boardId/objects/batch`, `PATCH /api/boards/:boardId/objects/:id`, `DELETE /api/boards/:boardId/objects/:id`
  - Sharing: `GET /api/boards/:boardId/access`, `POST /api/boards/:boardId/members`, `DELETE /api/boards/:boardId/members/:userId`, `POST /api/boards/:boardId/share-links`, `PATCH /api/boards/:boardId/share-links/:token`, `DELETE /api/boards/:boardId/share-links/:token`, `GET /api/share/:token`, `POST /api/share/:token/join`
  - Logs & Eval: `GET /api/boards/:boardId/logs`, `GET /api/audit-logs`, `POST /api/eval/session`
  - Realtime (`M3`): `WS /ws/boards/:boardId` (`ws:connected`, `ping`/`pong`, `yjs:sync`, `yjs:update`, `yjs:ack`, `ws:error`, `presence:state`, `presence:join`, `presence:cursor`, `presence:selection`, `presence:transform`, `presence:role`, `presence:leave`, `access:updated`, `access:revoked`)

## 2. Testing Tooling Rationale

Mirro is a **zero-build, low-memory ESM app** (target: 256 MB RAM) with 5 runtime dependencies (`dotenv`, `express`, `mysql2`, `ws`, `yjs`). Installing Jest + Babel + jsdom would add unnecessary bloat. Instead, the QA suite uses **Node 22's built-in test runner (`node:test`), `node:assert/strict`, `node:vm`, `module.registerHooks`, and `--experimental-test-coverage`** — zero extra packages, native `describe()`/`test()`, full middleware DB mocking, browser-module sandboxing, loopback WebSocket tests, and real line/branch/function coverage.

### Test Suite Layout
- `tests/run-all.mjs` — unified 4-set runner (`npm test` / `npm run test:all`) + plain-English terminal/HTML/Markdown report generator (`tests/reports/test-report.html`, `tests/reports/test-report.md`)
- `tests/json-reporter.mjs` — structured NDJSON `node --test` reporter
- `tests/setup/test-setup.js` — mock Express `req`/`res`/`next`, mock MySQL pool loader, `node:vm` browser loader
- `tests/unit/auth.test.js` — `TC_AUTH_001`..`015`
- `tests/unit/validation.test.js` — `TC_VAL_001`..`012`
- `tests/unit/business-logic.test.js` — `TC_BL_001`..`014`
- `tests/unit/client-modules.test.js` — `TC_CLIENT_001`..`008`
- `tests/unit/realtime-gateway.test.js` — `TC_WS_001`..`007`
- `tests/unit/realtime-crdt.test.js` — `TC_CRDT_001`..`009`, `TC_SHARE_001`
- `tests/unit/realtime-client.test.js` — `TC_CLIENT_RT_001`..`007`
- `tests/unit/realtime-presence.test.js` — `TC_PRES_001`..`007`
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
| TC_AUTH_015 | Auth / RBAC | Negative/Boundary | Unknown roles, mismatched `verifyPassword` length & missing `boardId` | Mock pool / Node crypto | `hasBoardRole('guest')`, `verifyPassword('pass', null/'salt:aa')`, missing `params.boardId` | Returns `false` / `400 Board ID required` | Exact match | PASS | Medium |
| TC_VAL_001 | Validation | Positive/Negative | `ALLOWED_TYPES` allowlist | None | 7 M2 types + `script`, `__proto__`, `""` | 7 valid, 3 rejected | 7/7 valid, 3 rejected | PASS | High |
| TC_VAL_002 | Validation | Positive/Negative | `ALLOWED_FONTS` & `normalizeFontFamily` | None | `SERIF`, `  mono  `, `comic-sans`, `""`, `null` | Lowercase valid or `'sans'` | Exact match | PASS | Medium |
| TC_VAL_003 | Validation | Positive | `DEFAULT_OBJECT_STYLE` completeness | None | All 7 M2 types | All required style/align/zIndex keys exist | 7/7 complete | PASS | High |
| TC_VAL_004 | Validation | Boundary | `clampCoord` extremes & non-finite | None | `-450`, `123.7`, `±999999`, `'NaN'`, `Infinity` | Rounded & clamped `[-100000, 100000]` | Exact match | PASS | Medium |
| TC_VAL_005 | Validation | Boundary | `clampObjectSize` shapes & connectors | None | Min/max shapes, signed/zero/NaN connectors | Clamped shapes; signed connectors kept | Exact match | PASS | High |
| TC_VAL_006 | Validation | Boundary | `normalizeRotation` wrapping | None | `0`, `360`, `-45`, `405.4`, `-721`, `'bad'` | `[0, 0, 315, 45, 359, 0]` | `[0, 0, 315, 45, 359, 0]` | PASS | Medium |
| TC_VAL_007 | Validation | Boundary | `clampFontSize` & `stepFontSize` | None | Auto(0), extremes, default & `0` delta, +/- steps per type | `0` or clamped `10..96` | Exact match | PASS | Medium |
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
| TC_BL_014 | Geometry | Boundary/Functional | Null input guards & nested frame / vertical connector mirroring | None | Null geometry args + nested frame + vertical child connector Y-flip | Safe fallbacks (`[]`, `new Set()`, `{ minX: 0... }`); inner frame & vertical connector mirrored | Exact match | PASS | Medium |
| TC_CLIENT_001 | undo.js | Positive | Push -> undo -> redo state transitions | `node:vm` | Single action | Value & `canUndo`/`canRedo` toggle | Exact match | PASS | High |
| TC_CLIENT_002 | undo.js | Boundary | `maxSteps` cap & redo invalidation | `node:vm` | `maxSteps=2`, 3 pushes | Only last 2 undone; redo cleared | `['u3','u2']` | PASS | Medium |
| TC_CLIENT_003 | undo.js | Negative | Undo failure rollback | `node:vm` | Action throwing `Network offline` | Rejects & preserves action on stack | `canUndo=true, canRedo=false` | PASS | High |
| TC_CLIENT_004 | undo.js | Functional | Keyboard shortcuts ignore INPUT/TEXTAREA | `node:vm` | `Ctrl+Z`, `Ctrl+Y` | Ignored in textarea; active on canvas | `['undo','redo']` | PASS | Medium |
| TC_CLIENT_005 | api.js | Positive | Token storage lifecycle | `node:vm` | set/get/clear | `null -> tok_abc -> null` | Exact match | PASS | High |
| TC_CLIENT_006 | api.js | Positive | Injects Bearer & Content-Type headers | `node:vm` | Logged-in GET | Sends `Authorization: Bearer ...` | Verified | PASS | High |
| TC_CLIENT_007 | api.js | Negative | Non-OK HTTP throws Error with `.status` | `node:vm` | `403 { error }` | Error status=403 & server message | Exact match | PASS | Medium |
| TC_CLIENT_008 | api.js | Boundary | Non-JSON error body fallback | `node:vm` | `502` invalid JSON | Error status=502 & fallback text | `Request failed (502)` | PASS | Low |
| TC_CLIENT_009 | client-modules.test.js | Functional | Offline inline editor close on Done or box switch | `node:vm` | Open editor -> switch selection -> Done toggle -> close btn | Editor closes cleanly, selection clears without stale selection | Verified | PASS | Medium |
| TC_DB_001 | Database | Positive | All 11 tables in `sql/schema.sql` | File read | Regex table check | All 11 `CREATE TABLE IF NOT EXISTS` present | 11/11 present | PASS | High |
| TC_DB_002 | Database | Functional | Zero `ALTER TABLE` in `sql/schema.sql` | File read | Regex check | `false` | `false` | PASS | Medium |
| TC_DB_003 | Database | Functional | All M2 columns defined inline | File read | `boards` & `board_objects` cols | All 13 cols present | Verified | PASS | High |
| TC_DB_004 | Database | Functional | Foreign keys & delete policies | File read | FK scan | >=12 FKs, CASCADE/SET NULL verified | Verified | PASS | High |
| TC_DB_005 | Database | Positive | Seeded templates valid JSON & types | File read | 3 starter templates | Valid JSON arrays, allowed types | 3 templates valid | PASS | Medium |
| TC_DB_006 | Security | Security | DB pool config & no hardcoded secret | File read | `src/config/env.js` & `src/database/pool.js` | Env vars, `utf8mb4`, `connectionLimit: 5` | Verified | PASS | High |
| TC_DB_007 | Security | Security | Eval hook env-gated | File read | `src/modules/eval/eval.*` | `403` unless `ENABLE_EVAL_HOOKS === 'true'` | Verified | PASS | High |
| TC_DB_008 | Security | Security | No raw `req.*` SQL string interpolation | File read | `src/**/*.js` | Zero `${req.(body\|params\|query)` in SQL | `false` | PASS | High |
| TC_WS_001 | realtime.auth | Positive/Boundary | WS path parser & Bearer/query token extractor | None | Valid, bad, traversal paths; header/query/missing tokens | Valid boardId & precedence extracted; traversal rejected | Exact match | PASS | High |
| TC_WS_002 | realtime.gateway | Security | Reject missing/expired WS login tokens | Loopback WS + mock pool | Missing & expired tokens | HTTP `401`, `totalConnections=0` | `401` on both | PASS | High |
| TC_WS_003 | realtime.gateway | Security | Reject non-member WS upgrade | Loopback WS + mock pool | Valid outsider token | HTTP `403 No access to this board` | `403` verified | PASS | High |
| TC_WS_004 | realtime.gateway | Negative | Reject unknown WS route path | Loopback WS | `/ws/unknown/path` | HTTP `404` | `404` verified | PASS | Medium |
| TC_WS_005 | realtime.gateway | Positive | Authorized editor+viewer connect & room cleanup | Loopback WS + mock pool | Editor (header) + viewer (query) | `ws:connected` w/ roles; `roomCount=0` after close | Exact match | PASS | High |
| TC_WS_006 | realtime.gateway | Negative/Functional | Ping keepalive & malformed frame handling | Loopback WS + mock pool | `{ type:'ping' }` & `'not-valid-json'` | `pong` then `ws:error` without crash | `['pong','ws:error']` | PASS | Medium |
| TC_WS_007 | realtime.auth | Negative/Boundary | Malformed URI percent-encoding, null sockets & invalid DB role | Mock pool | `/ws/boards/%E0%A4%A`, `null` req/URL, blank token, missing session & invalid role | `null` boardId/token; `{ status: 401 }` / `{ status: 403 }` | Exact match | PASS | Medium |
| TC_CRDT_001 | realtime.sync | Security/Boundary | `sanitizeCrdtObject` allowlist & clamping | None | Invalid `script` type; extreme coords/XSS color/font | Blocks invalid type; clamps & sanitizes | Exact match | PASS | High |
| TC_CRDT_002 | realtime.rooms | Functional | Lazy `Y.Doc` seed from DB & idle room eviction | Loopback WS + mock pool | Seeded board/object; disconnect | Client receives seed; room evicted after idle timer | `roomCountAfterEvict=0` | PASS | High |
| TC_CRDT_003 | realtime.rooms | Functional | Concurrent editor field edits merge & converge | Two WS clients + `Y.Doc` | A moves `x,y` while B updates `color` | Both converge identically (`x=320`, `#BBF7D0`) | Exact match | PASS | High |
| TC_CRDT_004 | realtime.rooms | Security | Block viewer writes & non-owner board rename | Two WS clients + `Y.Doc` | Viewer create + editor `meta.name` rename | Both receive `ws:error (FORBIDDEN)`; state protected | Both blocked & preserved | PASS | High |
| TC_CRDT_005 | realtime.sync | Functional | Transactional MySQL flush (upsert/delete/meta) | Mock pool SQL capture | Upsert, bgColor update, delete | `ON DUPLICATE KEY UPDATE`, `UPDATE boards`, `DELETE` | All 3 flushed | PASS | High |
| TC_CRDT_006 | realtime.rooms | Functional | REST mutations propagate into active Yjs rooms | Loopback WS + mock pool | `applyRestMutation` active & inactive | Inactive no-op; active broadcasts `originUserId:'rest'` | `received=1`, synced | PASS | High |
| TC_CRDT_007 | realtime.gateway | Security/Functional | Live role upgrade/downgrade enforcement & revocation kick | Loopback WS + mock pool | Notify upgrade -> editor, downgrade -> viewer, remove | Editor writes succeed; downgraded writes blocked; removed closes `4003` | `closeCode=4003` | PASS | High |
| TC_CRDT_008 | realtime.sync | Negative/Boundary | Sanitizer fallbacks, missing board seed & SQL rollback on flush error | Mock pool + `Y.Doc` | `raw = null`, fallback `raw.id`, missing board, non-YMap slot, empty & error flush | Safe defaults; skips non-YMap; re-queues dirty IDs & rolls back on SQL error | Exact match | PASS | High |
| TC_CRDT_009 | realtime.rooms + sync + gateway | Stress/Concurrency | 12 concurrent editors & offline/reconnect merge convergence | Loopback WS + mock pool + 12 `Y.Doc`s | 12 simultaneous joins & creates, same-object field edits, 2 clients offline edits, reconnect & DB flush | Single DB seed (`1`), zero conflicts, all 12 `Y.Doc`s converge identically on 16 objects & flush cleanly | `all12Converged=true` | PASS | High |
| TC_CRDT_010 | realtime.rooms | Functional | Realtime WebSocket creates, edits, deletes & meta updates record activity logs | Loopback WS + mock pool + `Y.Doc` | Create note, edit text, change background, delete note | `INSERT INTO activity_logs` captures `object.added`, `object.updated`, `board.background`, `object.deleted` | Exact match | PASS | High |
| TC_SHARE_001 | share.service | Functional | Update active share link role & emit live access hooks | Mock pool + room handler | `updateShareLink` invalid/missing/valid; member invite/remove/upgrade | `400`/`404`/`200`; emits `[editor, null, editor]` | `events=3` | PASS | High |
| TC_CLIENT_RT_001 | realtime-sync.js | Positive | Load `vendor/yjs.min.js` & apply `yjs:sync` | `node:vm` + FakeWS | Seeded server `Y.Doc` update | Applies title, bg, object; status `live:Live` | Exact match | PASS | High |
| TC_CLIENT_RT_002 | realtime-sync.js | Functional | Local `Undo`/`Redo` isolates remote strokes | `node:vm` + FakeWS | Local `objA` + remote `obj_peer_B` | Undo removes only `objA`; redo restores `objA` | `obj_peer_B` untouched | PASS | High |
| TC_CLIENT_RT_003 | realtime-sync.js | Functional | Offline pending queue flushes on reconnect | `node:vm` + FakeWS | Edits while `CONNECTING`, then open | Queued `2`, merged flush sends `1` delta on open | `pendingAfter=0` | PASS | High |
| TC_CLIENT_RT_004 | realtime-sync.js | Functional | Atomic `batchMutate` & single-step undo | `node:vm` + FakeWS | Update 2 objects in one batch | Both applied; 1 undo reverts both atomically | Verified | PASS | High |
| TC_CLIENT_RT_005 | realtime-sync.js | Functional | Pre-sync seed clock safety & Undo/Redo WS delta sync | `node:vm` + FakeWS + server `Y.Doc` | Pre-sync seeded object -> sync -> edit/create/undo/redo/patch | No Yjs clock gap; server converges at every step | `undoRedoSynced=true` | PASS | High |
| TC_CLIENT_RT_006 | realtime-sync.js | Functional | Live `access:updated`/`access:revoked` & stop reconnect | `node:vm` + FakeWS | `access:updated`, `access:revoked`, `close(4003)` | Forwards events; halts reconnect on `4003` | `activeAfter4003=false` | PASS | High |
| TC_CLIENT_RT_007 | realtime-sync.js | Resilience/Offline | Browser `offline`/`online`, pong watchdog & unacked requeue | `node:vm` + FakeWS | DevTools `offline` + offline create + `online` + `yjs:ack` + silent pong timeout | Shows `Offline`, queues offline edit, flushes & acks on reconnect, requeues unacked edits on watchdog drop | `offlineQueued=true, ackCleared=true, watchdogRequeued=true` | PASS | High |
| TC_PRES_001 | realtime.presence | Security/Boundary | Cursor clamping, tool allowlist & email omission | None | Extreme/NaN coords, bad tool, join/cursor/leave | Clamped `[-100000,100000]`, safe tool, no `email` | Exact match | PASS | High |
| TC_PRES_002 | realtime.gateway | Functional | Relay `presence:state/join/cursor/leave` | Loopback WS + mock pool | Two collaborators connect, move cursor, leave | Join, cursor `(420,180)`, leave relayed; no emails | Verified | PASS | High |
| TC_PRES_003 | presence.js | Functional/Boundary | Multi-tab avatar deduplication & stale cursor expiry | `node:vm` | 2 tabs for Ada + clock `+20s` + fresh cursor | `uniqueUsers=1`; cursor hides past `15s`, restores | Exact match | PASS | Medium |
| TC_PRES_004 | realtime.presence + gateway | Security/Functional | Relay `presence:selection` & block viewer spoof | Loopback WS + mock pool | Editor sends `selectedIds/editingId`; viewer sends spoof | Editor selection relayed; viewer selection forced empty | `editorRelayed=true` | PASS | High |
| TC_PRES_005 | presence.js | Functional | Aggregate remote editing badges & Canvas 2D pills | `node:vm` + mock Canvas 2D | Multi-tab editor + selector; role downgrade `viewer` | Draws `Ada · editing` & `Grace`; clears on downgrade | Verified | PASS | High |
| TC_PRES_006 | realtime.presence | Boundary/Functional | Selection caps (`50`), missing-room/connection guards & multi-tab leave | None | Null/non-array payloads, 80-item selection, partial cursor updates, multi-tab remove | Capped at 50; safe no-ops on missing IDs; `getStats()`/`clear()` verified | Exact match | PASS | Medium |
| TC_PRES_007 | realtime.presence + gateway + presence.js | Security/Functional | Live drag transform relay (`presence:transform`) & viewer spoof block | Loopback WS + mock pool + `node:vm` | Editor drags `obj_drag` (`x,y,w,h,rotation`), viewer spoofs `obj_hack`, role downgrade | Live transform relayed & applied visually; viewer spoof stripped; clears on release/downgrade | `liveDragRelayed=true` | PASS | High |
| TC_API_001..009 | Live API | E2E/RBAC | `tests/api-rbac.test.js` (9 groups) | Live MySQL + `ENABLE_EVAL_HOOKS=true` | Run `npm run test:api` locally | All M1/M2 endpoints + 4-role RBAC pass | Not executed in sandbox (no MySQL daemon) | BLOCKED | High |

## 4. Final QA Report (Executed Results)

- **Project Modules Analyzed:** 11 DB tables, 10 modular backend domains (`src/modules/`), REST routes + `WS /ws/boards/:boardId`, 5 HTML pages, `public/js/vendor/yjs.min.js`, 11 board canvas modules (`public/js/board/`) + core/component/page scripts
- **Total Automated Checks Orchestrated by `npm test`:** **120** (`21` smoke + `82` unit/client/realtime + `8` DB/security + `9` live API/RBAC groups)
- **Passed (executed offline):** **111** (`90/90` in `npm run test:coverage` + `21/21` in `node --test tests/unit.test.js`)
- **Failed:** **0** in verified runs
- **Skipped offline (environment):** **9** live API/RBAC subtests (`tests/api-rbac.test.js` requires a running MySQL instance with `ENABLE_EVAL_HOOKS=true` on the user's machine)
- **Code Coverage (Node 22 `npm run test:coverage` — 90/90 PASS):**
  - `src/constants/board.constants.js`: **100.00% line**, **100.00% branch**, **100.00% function**
  - `src/middleware/auth.middleware.js`: **100.00% line**, **100.00% branch**, **100.00% function**
  - `src/modules/realtime/realtime.auth.js`: **100.00% line**, **100.00% branch**, **100.00% function**
  - `src/modules/realtime/realtime.presence.js`: **100.00% line**, **98.11% branch**, **100.00% function**
  - `src/modules/realtime/realtime.sync.js`: **100.00% line**, **98.88% branch**, **100.00% function**
  - `src/utils/board-geometry.js`: **100.00% line**, **97.12% branch**, **100.00% function**
  - `src/utils/crypto.js`: **100.00% line**, **91.30% branch**, **100.00% function**
  - `src/utils/format.js`: **100.00% line**, **100.00% branch**, **100.00% function**
  - `src/utils/validation.js`: **100.00% line**, **98.80% branch**, **100.00% function**
  - **Combined (`src/` covered units):** **100.00% line**, **97.96% branch**, **100.00% function** *(remaining ~2.04% branches are defensive OS/crypto error callbacks and null-coalescing guards unreachable under normal Node runtime without altering production code)*

### Defects Identified During Code Review
1. **Fixed (Medium) — `POST /api/boards` template sizing (`src/modules/boards/board.service.js`):** Replaced hardcoded `min 140×110` clamp with `clampObjectSize(type, obj.w, obj.h)` so future `text`, `halfcircle`, and reverse-delta `connector` templates keep accurate dimensions.
2. **Fixed (Medium) — `POST /api/boards/:boardId/objects/batch` validation (`src/modules/objects/object.validation.js`):** Now rejects invalid `type`, `fontFamily`, `textAlign`, and `textVAlign` with `400` before opening a DB transaction (matching `POST` and `PATCH`), with assertions added to `tests/api-rbac.test.js`.
3. **Low — `POST /api/auth/register` email check (`src/modules/authentication/auth.validation.js`):** Uses `!email.includes('@')` only, allowing incomplete strings like `a@` or `@b`.
4. **Low — `POST /api/boards/:boardId/share-links` negative `expiresInDays` (`src/modules/sharing/share.service.js`):** Clamps negative values to `1` day instead of returning `400`.
5. **Low — `PATCH /api/boards/:boardId/objects/:id` color fallback (`src/modules/objects/object.service.js`):** Invalid hex values silently fall back to the previous color (`200 OK`), unlike `PATCH /background` which returns `400`.
6. **Low — `DELETE /api/boards/:boardId/objects/:id` log label (`src/modules/objects/object.service.js`):** Formats `halfcircle` without a space, whereas `POST`/`PATCH` format it as `half circle`.
7. **Fixed (M3 High) — Missing `public/js/vendor/yjs.min.js`:** Bundled `yjs` (`91.9 KB` IIFE) with `esbuild` so browser CRDT sync loads offline with zero CDN dependency.
8. **Fixed (M3 Medium) — `node:vm` intrinsic mismatch in `realtime-client.test.js`:** Removed host-realm JS constructors (`Object`, `Array`, `String`, `Number`, `Map`, etc.) from `vm.createContext()` so Yjs internal constructor checks succeed.
9. **Fixed (M3 Medium) — Unattached `Y.Map` reads (`realtime-sync.js`, `realtime-crdt.test.js`):** Ensured `objectsMap.set(id, yMap)` runs before reading/mutating fields, eliminating Yjs warnings in `TC_CRDT_003`–`005`.
10. **Fixed (M3 Low) — Cross-VM assertion in `TC_PRES_003` (`realtime-presence.test.js`):** Asserted `.cursor.x` and `.cursor.y` explicitly instead of cross-realm object reference equality.
11. **Fixed (M3 High) — Pre-sync Yjs clock gap & Undo/Redo sync (`public/js/board/realtime-sync.js`, `TC_CLIENT_RT_005`):** Seeded pre-sync state via a throwaway `Y.Doc`, hydrated cleanly on first `yjs:sync`, and transmitted `origin === undoManager` deltas over WebSocket so viewers and MySQL converge on every edit, create, delete, and Undo/Redo.
12. **Fixed (M3 Medium) — Live permission sync & inline Share modal role controls (`realtime.gateway.js`, `share.*`, `share.js`, `share-access.css`, `init.js`, `TC_CRDT_007`, `TC_CLIENT_RT_006`, `TC_SHARE_001`):** Added `PATCH /api/boards/:boardId/share-links/:token`, live `access:updated`/`access:revoked`/`presence:role` WebSocket events, Share modal CSS alignment fixes, and inline role dropdowns for both existing members and active share links.
13. **Added (M3 Enhancement) — Live remote object selection & inline editing badges (`realtime.presence.js`, `realtime.gateway.js`, `presence.js`, `renderer.js`, `editor.js`, `init.js`, `realtime-sync.js`, `TC_PRES_004`–`005`):** Broadcasts sanitized `presence:selection` (`selectedIds`, `editingId`) from editors/owners, strips viewer selection frames server-side, clears indicators on downgrade/leave, and renders color-coded selection/editing outlines with collaborator badges (`Name` / `Name · editing`) on Canvas 2D.
14. **Fixed (M3 UX) — Real-time object drag/resize/rotate streaming before pointer release (`interactions.js`, `renderer.js`, `presence.js`, `realtime-sync.js`, `realtime.presence.js`, `realtime.gateway.js`, `TC_PRES_007`):** Streams throttled (`32ms`), RBAC-validated `presence:transform` geometry patches (`x, y, w, h, rotation`) during active drags so collaborators see objects move smoothly in real time before `pointerup` commits the atomic Yjs update + Undo step and clears the preview transform.
15. **Fixed (M3 Resilience) — DevTools Offline & half-open socket edit loss (`realtime-sync.js`, `realtime.gateway.js`, `layout.css`, `TC_CLIENT_RT_007`):** Added `window` `offline`/`online` listeners + `navigator.onLine` guards (displaying the red `Offline` badge and queuing edits immediately), a `ping`/`pong` watchdog timeout, and `yjs:ack` tracking so unacknowledged edits automatically requeue and flush on reconnect.
16. **Fixed (M3 UX) — Offline inline editor persistence on toolbar close (`public/board.html`, `public/js/board/init.js`, `public/js/board/editor.js`, `TC_CLIENT_009`):** Added close (`×`) button to floating selection toolbar, dynamic "Edit"/"Done" label toggle, and automatic cleanup when switching between boxes so open editors close cleanly without keeping stale selections.
17. **Fixed (M3 Audit) — Real-time WebSocket mutations bypassed activity logs (`src/modules/realtime/realtime.rooms.js`, `TC_CRDT_010`):** Observed Yjs `objectsMap` and `metaMap` deep changes for `{ source: 'ws' }`, queued user mutations, and consolidated them into `logActivity()` calls (`object.added`, `object.updated`, `object.deleted`, `board.background`, `board.renamed`) during debounced room flushes so events appear in the Activity drawer.

### Recommendations
1. Run `npm test` locally (and optionally with temporary `ENABLE_EVAL_HOOKS=true` + running MySQL server to include Set 4) to refresh `tests/reports/test-report.*` before starting M4 snapshots & version history.
2. Add lightweight service-level unit tests with mocked models for `src/modules/*/*.service.js` to extend coverage beyond core helpers, middleware, and realtime modules.
3. Keep `ENABLE_EVAL_HOOKS=false` in production and add a basic rate limiter on `/api/auth/login` and `/api/auth/register`.
