# Mirro — Automated Test Report

**Run Date:** Dec 26, 2026, 9:58:16 PM  
**Overall Verdict:** **ALL CHECKS PASSED**

## Overall Summary

| Metric | Value |
| --- | --- |
| Total Checks | **178** |
| Passed | **178** |
| Failed | **0** |
| Blocked (Env / Real MySQL Required) | **0** |
| Skipped | **0** |
| Full Backend Line Coverage (`src/**/*.js`) | **93.23%** |
| Full Backend Branch Coverage (`src/**/*.js`) | **77.67%** |
| Full Backend Function Coverage (`src/**/*.js`) | **86.16%** |
| Core 9-File Subset Avg (Lines) | **99.55%** |

## Set 1 — Core Whiteboard & Helper Checks (21 Real-MySQL Checks)

Executed directly against real MySQL database "superhero_acio_hackathon".

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (Check 01) | **PASS** | Board roles follow owner > editor > commenter > viewer permissions |
| 2 (Check 02) | **PASS** | Invite links can grant viewer/commenter/editor access, never board owner |
| 3 (Check 03) | **PASS** | Only the 7 supported whiteboard item types are allowed (unsafe types blocked) |
| 4 (Check 04) | **PASS** | Only the 5 supported font styles are allowed |
| 5 (Check 05) | **PASS** | Every new board and item gets its own unique ID |
| 6 (Check 06) | **PASS** | Login session tokens are unique and securely hashed before saving |
| 7 (Check 07) | **PASS** | User passwords are hashed safely in MySQL and wrong passwords are rejected |
| 8 (Check 08) | **PASS** | Login authorization header extracts the session token safely |
| 9 (Check 09) | **PASS** | Saved board templates load cleanly from both string and JSON formats |
| 10 (Check 10) | **PASS** | Canvas positions support negative coordinates and stay within safe bounds |
| 11 (Check 11) | **PASS** | New blank boards receive a readable "Untitled - date/time" default title |
| 12 (Check 12) | **PASS** | Long note text is trimmed cleanly for activity log previews |
| 13 (Check 13) | **PASS** | All 7 whiteboard shape types have complete default sizes and styles |
| 14 (Check 14) | **PASS** | Shape sizes stay within safe limits while arrows can point in any direction |
| 15 (Check 15) | **PASS** | Rotation angles, font names, font sizes, and color codes reject invalid values |
| 16 (Check 16) | **PASS** | Bounding boxes calculate accurately for normal, rotated, and arrow items |
| 17 (Check 17) | **PASS** | Font size +/- buttons, text highlights, and boolean flags update cleanly |
| 18 (Check 18) | **PASS** | Layer order buttons move items forward, to front, backward, and to back |
| 19 (Check 19) | **PASS** | Flipping (mirroring) horizontally or vertically works for shapes, arrows, and frames with items inside |
| 20 (Check 20) | **PASS** | Hidden-layer detector finds items buried completely under larger shapes |
| 21 (Check 21) | **PASS** | Horizontal and vertical text alignment settings reject invalid values |

## Set 2 — Auth, Validation, Logic, Canvas, Client & Realtime Checks (68 Real-MySQL Checks)

Executed directly against real MySQL database "superhero_acio_hackathon".

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (TC_AUTH_001) | **PASS** | User passwords are hashed with a unique salt in MySQL and verified on login |
| 2 (TC_AUTH_002) | **PASS** | Wrong, empty, or corrupted DB password hashes are always rejected on login |
| 3 (TC_AUTH_003) | **PASS** | Every login session persists a unique SHA-256 token hash in MySQL sessions |
| 4 (TC_AUTH_004) | **PASS** | Authorization header extraction enforces valid Bearer format against live sessions |
| 5 (TC_AUTH_005) | **PASS** | Board role hierarchy (Owner > Editor > Commenter > Viewer) is enforced from MySQL |
| 6 (TC_AUTH_006) | **PASS** | Share links cannot grant Owner access and MySQL ENUM blocks owner link rows |
| 7 (TC_AUTH_007) | **PASS** | Protected actions block signed-out requests and revoked MySQL sessions (401 Unauthorized) |
| 8 (TC_BL_001) | **PASS** | New boards and objects generate unique prefixed IDs saved in MySQL |
| 9 (TC_BL_002) | **PASS** | Blank boards receive and persist a readable "Untitled - date/time" name in MySQL |
| 10 (TC_BL_003) | **PASS** | Long note text is shortened cleanly in real MySQL activity_logs |
| 11 (TC_BL_004) | **PASS** | Bounding boxes calculate accurately on real MySQL-loaded boxes, arrows, and rotated shapes |
| 12 (TC_BL_005) | **PASS** | Layer tiers classify frame/shape/connector accurately from MySQL board_objects |
| 13 (TC_BL_006) | **PASS** | Empty or invalid layer reorder commands leave MySQL z_index rows unchanged |
| 14 (TC_BL_007) | **PASS** | Front, Forward, Backward, and Back layer reorders persist accurately to MySQL |
| 15 (TC_BL_008) | **PASS** | Flipping a connector arrow persists reversed signed dimensions in MySQL |
| 16 (TC_BL_009) | **PASS** | Flipping a frame mirrors frame + children + arrows together and persists to MySQL |
| 17 (TC_BL_010) | **PASS** | Flipping rotated frames persists updated rotation in MySQL and rejects invalid axis |
| 18 (TC_BL_011) | **PASS** | Layer stack order sorts real MySQL objects connectors -> shapes -> frames |
| 19 (TC_BL_012) | **PASS** | Hidden-object detector spots buried shapes loaded from MySQL |
| 20 (TC_BL_013) | **PASS** | Bringing a hidden item forward in MySQL clears its hidden warning on reload |
| 21 (TC_BL_014) | **PASS** | Geometry and mirror helpers guard null inputs and persist nested frame Y-mirror in MySQL |
| 22 (TC_CANVAS_001) | **PASS** | geometry.js transforms and computes bounds on real MySQL-loaded rotated object |
| 23 (TC_CANVAS_002) | **PASS** | hit-testing.js detects handles on real MySQL objects and blocks read-only viewers |
| 24 (TC_CANVAS_003) | **PASS** | hit-testing.js orders hits connector -> shape -> frame on real MySQL objects |
| 25 (TC_CANVAS_004) | **PASS** | layers-stack.js computes tier-isolated zIndex updates and persists them to real MySQL |
| 26 (TC_CANVAS_005) | **PASS** | layers-stack.js detects occluded real MySQL shapes and ignores transparent text/frames |
| 27 (TC_CLIENT_001) | **PASS** | Undo and Redo revert and replay real MySQL object edits cleanly |
| 28 (TC_CLIENT_002) | **PASS** | Undo history enforces maxSteps=2 cap and clears redo stack while persisting in MySQL |
| 29 (TC_CLIENT_003) | **PASS** | Failed Undo against real MySQL API keeps the step queued for retry |
| 30 (TC_CLIENT_004) | **PASS** | Ctrl+Z / Ctrl+Y trigger real MySQL Undo/Redo and pause inside text inputs |
| 31 (TC_CLIENT_005) | **PASS** | Browser saves, reads, and clears a real MySQL session token in sessionStorage |
| 32 (TC_CLIENT_006) | **PASS** | Browser injects Bearer token to load real MySQL boards from /api/auth/me |
| 33 (TC_CLIENT_007) | **PASS** | Server 403 RBAC error from real MySQL board_members surfaces cleanly in api() |
| 34 (TC_CLIENT_008) | **PASS** | Non-JSON gateway error falls back cleanly after verifying live server + MySQL health |
| 35 (TC_CLIENT_009) | **PASS** | Offline inline editor loads real MySQL objects, closes cleanly, and handles box switching |
| 36 (TC_SVC_001) | **PASS** | errorMiddleware returns safe 500 JSON without leaking internal DB errors |
| 37 (TC_WS_001) | **PASS** | WebSocket path parser and token extractor authenticate real MySQL board socket and reject bad paths |
| 38 (TC_CRDT_001) | **PASS** | CRDT sanitizer blocks invalid script types and persists clamped connector dimensions in MySQL |
| 39 (TC_PRES_001) | **PASS** | Presence sanitizer clamps coords, allowlists tools, and omits emails using real MySQL board user |
| 40 (TC_PRES_003) | **PASS** | Browser presence client deduplicates live multi-tab MySQL user presence and expires stale cursors |
| 41 (TC_PRES_005) | **PASS** | Browser presence aggregates live remote editors from MySQL room and clears on viewer downgrade |
| 42 (TC_PRES_006) | **PASS** | Presence selection sanitizer caps selections at 50 real MySQL board objects |
| 43 (TC_M4_008) | **PASS** | History drawer loads real MySQL version history via HTTP and hides Save/Restore for viewers |
| 44 (TC_M5_001) | **PASS** | Comment @mention validation resolves strictly against real MySQL board_members |
| 45 (TC_M5_008) | **PASS** | Comments UI loads real MySQL comments via HTTP and hides mutating controls for viewers |
| 46 (TC_M5_009) | **PASS** | Per-object comment drawer isolates real MySQL object threads and pending @ badge clears on reply |
| 47 (TC_CLIENT_RT_001) | **PASS** | Browser Yjs bundle loads real MySQL board state over live WebSocket sync |
| 48 (TC_CLIENT_RT_002) | **PASS** | Ctrl+Z / Undo only reverts local user edits and leaves teammate MySQL objects intact |
| 49 (TC_CLIENT_RT_003) | **PASS** | Local offline edits queue cleanly and persist to MySQL upon WebSocket reconnect |
| 50 (TC_CLIENT_RT_004) | **PASS** | Batch mutations persist atomically to MySQL and revert in one undo step |
| 51 (TC_CLIENT_RT_005) | **PASS** | Pre-sync edits and Undo/Redo deltas persist with zero clock gap in MySQL |
| 52 (TC_CLIENT_RT_006) | **PASS** | Client halts reconnect after real MySQL member removal triggers close code 4003 |
| 53 (TC_CLIENT_RT_007) | **PASS** | Browser offline/online events preserve and flush real MySQL edits with yjs:ack |
| 54 (TC_CLIENT_RT_008) | **PASS** | Offline queue survives tab reload in localStorage and flushes into real MySQL |
| 55 (TC_CLIENT_RT_009) | **PASS** | Offline queue tolerates corrupt storage/quota errors and isolates real MySQL boards |
| 56 (TC_CLIENT_RT_010) | **PASS** | Concurrent offline vs online edits converge identically across A, B, and real MySQL |
| 57 (TC_VAL_001) | **PASS** | Only the 7 supported whiteboard shapes persist in MySQL and unsafe types return 400 |
| 58 (TC_VAL_002) | **PASS** | Only the 5 supported fonts persist in MySQL and unknown fonts are rejected with 400 |
| 59 (TC_VAL_003) | **PASS** | Every whiteboard shape type persists full default colors, sizes, and text styles in MySQL |
| 60 (TC_VAL_004) | **PASS** | Canvas positions allow negative coordinates and clamp extreme values in MySQL |
| 61 (TC_VAL_005) | **PASS** | Shape sizes clamp safely while connector arrows persist signed deltas in MySQL |
| 62 (TC_VAL_006) | **PASS** | Rotation angles wrap cleanly within 0..359 in MySQL and connectors force 0 |
| 63 (TC_VAL_007) | **PASS** | Font size controls and +/- steps clamp to 10..96px (or 0) in MySQL |
| 64 (TC_VAL_008) | **PASS** | Color settings accept hex colors in MySQL and strip harmful script or CSS text |
| 65 (TC_VAL_009) | **PASS** | Horizontal and vertical text alignment options reject unsupported values before MySQL write |
| 66 (TC_VAL_010) | **PASS** | Bold, italic, and flip flags round-trip between MySQL TINYINT(1) and JS booleans |
| 67 (TC_VAL_011) | **PASS** | Layer stack zIndex rounds and clamps within -1M..1M in MySQL |
| 68 (TC_VAL_012) | **PASS** | Real MySQL starter templates parse cleanly into valid board object arrays |

## Set 3 — Live Schema, Constraints, Templates & Security (8 Real-MySQL Checks)

Executed directly against real MySQL database "superhero_acio_hackathon".

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (TC_DB_001) | **PASS** | All 16 required database tables and idx_objects_board_z exist in real MySQL |
| 2 (TC_DB_002) | **PASS** | Fresh schema install executes cleanly with zero ALTER TABLE migrations and idempotent re-run |
| 3 (TC_DB_003) | **PASS** | Board background and all 12 object styling/layer columns exist in real MySQL |
| 4 (TC_DB_004) | **PASS** | Foreign keys in real MySQL enforce CASCADE on board delete and SET NULL on audit/workspace delete |
| 5 (TC_DB_005) | **PASS** | All 3 starter board templates in real MySQL contain valid JSON and allowed whiteboard shapes |
| 6 (TC_DB_006) | **PASS** | Active MySQL pool connects using env config, utf8mb4 charset, and connectionLimit=5 |
| 7 (TC_DB_007) | **PASS** | Live HTTP /api/eval/session endpoint returns 403 unless ENABLE_EVAL_HOOKS=true |
| 8 (TC_DB_008) | **PASS** | Parameterized queries block live SQL injection against MySQL and pass template interpolation audit |

## Set 4 — Deep Service, WS Gateway, CRDT, M4 History & M5 Comments (59 Real-MySQL Checks)

Executed directly against real MySQL database "superhero_acio_hackathon".

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (TC_AUTH_008) | **PASS** | Unknown or expired login sessions are blocked automatically |
| 2 (TC_AUTH_009) | **PASS** | Valid login sessions recognize the user and allow access |
| 3 (TC_AUTH_010) | **PASS** | Authentication handles database connection outages safely without crashing |
| 4 (TC_AUTH_011) | **PASS** | Non-members are blocked from opening private boards (403 Forbidden) |
| 5 (TC_AUTH_012) | **PASS** | Viewers and commenters are blocked from editing board items |
| 6 (TC_AUTH_013) | **PASS** | Board owners can perform all editing actions |
| 7 (TC_AUTH_014) | **PASS** | Permission checks handle database outages safely without crashing |
| 8 (TC_AUTH_015) | **PASS** | Edge guards handle unknown role comparisons, key length mismatch, and missing boardId param |
| 9 (TC_M5_002) | **PASS** | Object comment broadcasts live and notifies ONLY the tagged board member |
| 10 (TC_M5_003) | **PASS** | Mentioning a non-member returns 400 warning and inserts/notifies nothing |
| 11 (TC_M5_004) | **PASS** | Thread replies notify participants without duplicate mention alerts and resolve broadcasts live |
| 12 (TC_M5_005) | **PASS** | Only comment author or board owner can edit or delete a comment |
| 13 (TC_M5_006) | **PASS** | All M5 HTTP routes enforce 401 and viewer/commenter/editor/owner RBAC |
| 14 (TC_M5_007) | **PASS** | Board invite pushes live notification and notification inbox stays isolated per user |
| 15 (TC_M5_010) | **PASS** | @all and @everyone notify all other board members, dedupe on edit, and appear in UI autocomplete |
| 16 (TC_M5_011) | **PASS** | Blocks self-mentions and disambiguates duplicate names by email in API and UI |
| 17 (TC_DB_REAL_001) | **PASS** | All 16 schema tables, idx_objects_board_z index, and 3 starter templates exist in real MySQL |
| 18 (TC_DB_REAL_002) | **PASS** | Foreign keys, UNIQUE email, ENUM constraints, CASCADE & SET NULL behave accurately in MySQL |
| 19 (TC_DB_REAL_003) | **PASS** | Auth session persistence stores salted scrypt hashes, SHA-256 token hashes, and enforces expires_at |
| 20 (TC_DB_REAL_004) | **PASS** | Transaction rollback leaves zero partial rows when a multi-step MySQL write fails |
| 21 (TC_DB_REAL_005) | **PASS** | M4 MEDIUMBLOB snapshot/update/version round-trip and 2,000-object real MySQL hydration under 2s |
| 22 (TC_DB_REAL_006) | **PASS** | M5 comments thread cascade delete and per-user notification isolation in real MySQL |
| 23 (TC_M4_001) | **PASS** | seedRoomDocFromDb restores fast from compacted snapshot + newer updates and falls back safely |
| 24 (TC_M4_002) | **PASS** | compactBoard persists merged snapshot, prunes deltas, and resets active room counters |
| 25 (TC_M4_003) | **PASS** | createBoardVersion, getBoardVersionHistory, and pruneOldVersions enforce cap cleanly |
| 26 (TC_M4_004) | **PASS** | restoreBoardVersion handles 404/422, creates safety backup, and broadcasts live room delta |
| 27 (TC_M4_005) | **PASS** | 2,000-object Yjs snapshot encode/decode/seed completes under 2,000ms and pan skips O(N^2) occlusion |
| 28 (TC_M4_006) | **PASS** | flushRoom automatically compacts snapshot at the 40-update threshold and resets counters |
| 29 (TC_M4_007) | **PASS** | M4 HTTP routes enforce 401/403 RBAC across viewer, commenter, editor, and owner roles |
| 30 (TC_M4_009) | **PASS** | Post-restore edits survive server restart with continuous Yjs vector clocks and pendingStructs fallback |
| 31 (TC_CRDT_002) | **PASS** | Lazy room seeds Y.Doc from DB rows and evicts idle rooms cleanly after last user disconnects |
| 32 (TC_CRDT_003) | **PASS** | Concurrent field edits from two editors merge cleanly and converge to identical state |
| 33 (TC_CRDT_004) | **PASS** | Server blocks viewer/commenter writes and prevents non-owner editors from renaming the board |
| 34 (TC_CRDT_005) | **PASS** | Dirty CRDT upserts, deletes, and background edits flush transactionally to MySQL |
| 35 (TC_CRDT_006) | **PASS** | REST mutations propagate into active Yjs rooms and broadcast deltas to connected sockets |
| 36 (TC_CRDT_007) | **PASS** | Live access updates immediately enforce new role on active sockets and disconnect removed users |
| 37 (TC_SHARE_001) | **PASS** | Share service updates active link roles and notifies live room on member role change, removal, and link upgrade |
| 38 (TC_CRDT_008) | **PASS** | realtime.sync covers fallback sanitization, meta.name DB flush, empty flush, and rollback re-queue on SQL error |
| 39 (TC_CRDT_009) | **PASS** | 12 concurrent editors and offline/reconnect edits merge cleanly without conflicts |
| 40 (TC_CRDT_010) | **PASS** | Realtime WebSocket creates, edits, deletes, and background updates record activity logs |
| 41 (TC_CRDT_011) | **PASS** | Duplicate rename guard, replacement field diffing, and pre-eviction flush preserve state and logs |
| 42 (TC_WS_002) | **PASS** | WebSocket upgrade rejects missing, unknown, or expired login tokens with HTTP 401 |
| 43 (TC_WS_003) | **PASS** | WebSocket upgrade rejects signed-in users who are not members of the board with HTTP 403 |
| 44 (TC_WS_004) | **PASS** | WebSocket upgrade rejects unknown WebSocket routes cleanly with HTTP 404 |
| 45 (TC_WS_005) | **PASS** | Authorized collaborators connect with server-verified role and clean up empty rooms on leave |
| 46 (TC_WS_006) | **PASS** | WebSocket gateway answers ping keepalives and returns ws:error on malformed frames without crashing |
| 47 (TC_WS_007) | **PASS** | realtime.auth handles malformed URI encoding, missing tokens/req, and invalid DB role strings |
| 48 (TC_WS_008) | **PASS** | WebSocket gateway rejects connections past maxClientsPerBoard with HTTP 503 |
| 49 (TC_WS_009) | **PASS** | WebSocket gateway rejects binary/type-less frames with ws:error and answers yjs:sync-request |
| 50 (TC_WS_010) | **PASS** | Revoking board access closes ALL open tabs for that user with code 4003 without affecting peers |
| 51 (TC_WS_011) | **PASS** | /ws/notifications enforces 401 auth, delivers live user events without board rooms, and cleans up on close |
| 52 (TC_PRES_002) | **PASS** | WebSocket gateway relays presence:state, presence:join, presence:cursor, and presence:leave across collaborators |
| 53 (TC_PRES_004) | **PASS** | Sanitizer and WS gateway relay presence:selection for editors and block selection spoofing from viewers |
| 54 (TC_PRES_007) | **PASS** | Sanitizer, WS gateway, and browser presence relay live object drag transforms and block viewer spoofing |
| 55 (TC_SVC_002) | **PASS** | auth.service validates signup/login, blocks duplicate email & bad password, and logs out cleanly |
| 56 (TC_SVC_003) | **PASS** | workspace.service enforces non-empty names, owner-only rename/delete & keeps last workspace |
| 57 (TC_SVC_004) | **PASS** | board.service enforces workspace access, template lookup, rename/move, bgColor hex & delete |
| 58 (TC_SVC_005) | **PASS** | object.service validates create/update/delete/batch and zeroes connector rotation |
| 59 (TC_SVC_006) | **PASS** | eval.service blocks requests when ENABLE_EVAL_HOOKS is off and provisions 4 role tokens when enabled |

## Set 5 — Live HTTP Server, Database & Multi-User RBAC Checks (11 Feature Groups)

Executed against auto-started test server (http://127.0.0.1:60439) with MySQL.

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (Check 01) | **PASS** | Website pages load properly and server health check responds |
| 2 (Check 02) | **PASS** | Users can sign up, log in, load profile, and log out (blocks bad passwords) |
| 3 (Check 03) | **PASS** | Workspaces can be created, renamed, and deleted while protecting boards |
| 4 (Check 04) | **PASS** | Active starter board templates load for logged-in users |
| 5 (Check 05) | **PASS** | Boards can be created from templates, renamed, moved between workspaces, and deleted |
| 6 (Check 06) | **PASS** | All 7 whiteboard shape types, colors, fonts, mirror, layers, and batch edits save to MySQL |
| 7 (Check 07) | **PASS** | Collaborator invites and expiring share links enforce privacy and prevent owner downgrade |
| 8 (Check 08) | **PASS** | Board activity history and private personal audit logs stay strictly isolated per user |
| 9 (Check 09) | **PASS** | Owner, editor, commenter, and viewer role restrictions block unauthorized edits |
| 10 (Check 10) | **PASS** | Version history checkpoints, compaction, and reversible restore preserve objects and comments in MySQL |
| 11 (Check 11) | **PASS** | Threaded comments, @all, self-mention/duplicate-name guards, and private notifications persist in MySQL |

## Set 6 — M1 Security/IDOR, Phase 8 Eval Contracts & M4 Restart/2K Benchmark (11 Real-MySQL Checks)

Executed directly against real MySQL database "superhero_acio_hackathon".

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (TC_EVAL_001) | **PASS** | ENABLE_EVAL_HOOKS=false strictly blocks POST /api/eval/session with 403 |
| 2 (TC_EVAL_002) | **PASS** | POST /api/eval/session returns exact contract keys and never leaks tokens in logs |
| 3 (TC_EVAL_003) | **PASS** | GET/POST/PATCH /api/boards/:boardId/objects contracts and 4-role RBAC enforcement |
| 4 (TC_EVAL_004) | **PASS** | REST POST/PATCH mutations propagate into the live Yjs CRDT room and connected WS clients |
| 5 (TC_EVAL_005) | **PASS** | Simultaneous multi-user REST API writes produce zero lost objects or duplicates |
| 6 (TC_M1_SEC_001) | **PASS** | Registration, login, invalid credentials, duplicate email, missing/invalid/expired token, logout |
| 7 (TC_M1_SEC_002) | **PASS** | Cross-workspace and IDOR access across boards, objects, versions, comments, logs, and members is blocked |
| 8 (TC_M1_SEC_003) | **PASS** | Member invite, role change, share-link lifecycle, expired link, and privilege escalation prevention |
| 9 (TC_M4_RESTART_001) | **PASS** | Data written via REST + WS survives real child server.js restart, compaction, and restore |
| 10 (TC_M4_RESTART_002) | **PASS** | Interrupted/corrupt snapshot recovers seamlessly from normalized board_objects rows |
| 11 (TC_M4_BENCH_2000) | **PASS** | 2,000-object benchmark measures API latency, snapshot hydration, deserialization, and heap delta (<2000ms) |

## Full Backend Code Coverage (`src/**/*.js`)

| File | Lines Covered | Branches Covered | Functions Covered |
| --- | --- | --- | --- |
| `src/app.js` | 100.00% | 100.00% | 0.00% |
| `src/config/env.js` | 100.00% | 22.22% | 100.00% |
| `src/constants/board.constants.js` | 100.00% | 100.00% | 100.00% |
| `src/database/pool.js` | 100.00% | 85.71% | 100.00% |
| `src/middleware/async-handler.js` | 100.00% | 100.00% | 100.00% |
| `src/middleware/auth.middleware.js` | 100.00% | 100.00% | 100.00% |
| `src/middleware/error.middleware.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/authentication/auth.controller.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/authentication/auth.model.js` | 100.00% | 85.71% | 100.00% |
| `src/modules/authentication/auth.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/authentication/auth.service.js` | 98.29% | 86.67% | 100.00% |
| `src/modules/authentication/auth.validation.js` | 94.59% | 64.29% | 100.00% |
| `src/modules/boards/board.controller.js` | 75.00% | 100.00% | 40.00% |
| `src/modules/boards/board.model.js` | 97.84% | 78.57% | 100.00% |
| `src/modules/boards/board.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/boards/board.service.js` | 100.00% | 70.00% | 100.00% |
| `src/modules/comments/comment.controller.js` | 51.92% | 100.00% | 40.00% |
| `src/modules/comments/comment.model.js` | 98.42% | 48.84% | 100.00% |
| `src/modules/comments/comment.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/comments/comment.service.js` | 82.94% | 76.39% | 52.63% |
| `src/modules/comments/comment.validation.js` | 92.39% | 66.67% | 100.00% |
| `src/modules/eval/eval.controller.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/eval/eval.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/eval/eval.service.js` | 97.37% | 88.89% | 100.00% |
| `src/modules/health/health.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/history/history.controller.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/history/history.model.js` | 94.92% | 49.21% | 100.00% |
| `src/modules/history/history.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/history/history.service.js` | 95.70% | 61.70% | 66.67% |
| `src/modules/logs/log.controller.js` | 50.00% | 100.00% | 0.00% |
| `src/modules/logs/log.model.js` | 37.50% | 100.00% | 0.00% |
| `src/modules/logs/log.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/notifications/notification.controller.js` | 76.00% | 100.00% | 33.33% |
| `src/modules/notifications/notification.model.js` | 100.00% | 90.00% | 100.00% |
| `src/modules/notifications/notification.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/notifications/notification.service.js` | 100.00% | 60.00% | 100.00% |
| `src/modules/objects/object.controller.js` | 92.68% | 100.00% | 80.00% |
| `src/modules/objects/object.model.js` | 100.00% | 88.89% | 100.00% |
| `src/modules/objects/object.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/objects/object.service.js` | 82.45% | 69.33% | 100.00% |
| `src/modules/objects/object.validation.js` | 96.83% | 90.00% | 100.00% |
| `src/modules/realtime/realtime.auth.js` | 98.45% | 93.33% | 100.00% |
| `src/modules/realtime/realtime.gateway.js` | 91.78% | 80.00% | 80.00% |
| `src/modules/realtime/realtime.presence.js` | 99.28% | 63.24% | 100.00% |
| `src/modules/realtime/realtime.rooms.js` | 86.79% | 81.15% | 87.80% |
| `src/modules/realtime/realtime.sync.js` | 98.20% | 88.79% | 80.00% |
| `src/modules/sharing/share.controller.js` | 88.89% | 100.00% | 75.00% |
| `src/modules/sharing/share.model.js` | 100.00% | 80.00% | 100.00% |
| `src/modules/sharing/share.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/sharing/share.service.js` | 90.24% | 44.74% | 80.00% |
| `src/modules/templates/template.controller.js` | 70.00% | 100.00% | 0.00% |
| `src/modules/templates/template.model.js` | 75.00% | 100.00% | 50.00% |
| `src/modules/templates/template.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/workspaces/workspace.controller.js` | 90.00% | 100.00% | 75.00% |
| `src/modules/workspaces/workspace.model.js` | 96.83% | 80.00% | 100.00% |
| `src/modules/workspaces/workspace.routes.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/workspaces/workspace.service.js` | 96.88% | 80.95% | 100.00% |
| `src/utils/board-geometry.js` | 100.00% | 93.75% | 100.00% |
| `src/utils/crypto.js` | 100.00% | 92.00% | 100.00% |
| `src/utils/format.js` | 100.00% | 100.00% | 100.00% |
| `src/utils/logger.js` | 100.00% | 57.14% | 100.00% |
| `src/utils/validation.js` | 100.00% | 91.36% | 100.00% |
