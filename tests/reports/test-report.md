# Mirro — Automated Test Report

**Run Date:** Dec 26, 2026, 4:48:53 PM

## Overall Summary

| Metric | Value |
| --- | --- |
| Total Checks | **147** |
| Passed | **147** |
| Failed | **0** |
| Skipped | **0** |
| Line Coverage (Core Backend Modules) | **100.00%** |
| Function Coverage (Core Backend Modules) | **100.00%** |
| Branch Coverage (Core Backend Modules) | **98.27%** |

## Set 1 — Core Whiteboard & Helper Checks (21 Checks)

Verifies core roles, 7 shape types, 5 fonts, password encryption, bounds, mirrors, and hidden layers.

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (Check 01) | **PASS** | Board roles follow owner > editor > commenter > viewer permissions |
| 2 (Check 02) | **PASS** | Invite links can grant viewer/commenter/editor access, never board owner |
| 3 (Check 03) | **PASS** | Only the 7 supported whiteboard item types are allowed (unsafe types blocked) |
| 4 (Check 04) | **PASS** | Only the 5 supported font styles are allowed |
| 5 (Check 05) | **PASS** | Every new board and item gets its own unique ID |
| 6 (Check 06) | **PASS** | Login session tokens are unique and securely hashed before saving |
| 7 (Check 07) | **PASS** | User passwords are encrypted safely and wrong passwords are rejected |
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

## Set 2 — Accounts, Input Safety, Geometry, Realtime CRDT & Presence Checks (109 Checks)

Verifies login security, permission middleware, input sanitization, layer ordering, Yjs CRDT sync, browser Undo/Redo, and live presence avatars/cursors.

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (TC_AUTH_001) | **PASS** | User passwords are encrypted with a unique salt and verified accurately |
| 2 (TC_AUTH_002) | **PASS** | Wrong, empty, or corrupted passwords are always rejected |
| 3 (TC_AUTH_003) | **PASS** | Every login session generates a unique token and secure hash |
| 4 (TC_AUTH_004) | **PASS** | Session token extraction accepts valid headers and rejects invalid formats |
| 5 (TC_AUTH_005) | **PASS** | Board role hierarchy (Owner > Editor > Commenter > Viewer) blocks unauthorized roles |
| 6 (TC_AUTH_006) | **PASS** | Share links cannot accidentally give someone Owner access |
| 7 (TC_AUTH_007) | **PASS** | Protected actions block signed-out requests (401 Unauthorized) |
| 8 (TC_AUTH_008) | **PASS** | Unknown or expired login sessions are blocked automatically |
| 9 (TC_AUTH_009) | **PASS** | Valid login sessions recognize the user and allow access |
| 10 (TC_AUTH_010) | **PASS** | Authentication handles database connection outages safely without crashing |
| 11 (TC_AUTH_011) | **PASS** | Non-members are blocked from opening private boards (403 Forbidden) |
| 12 (TC_AUTH_012) | **PASS** | Viewers and commenters are blocked from editing board items |
| 13 (TC_AUTH_013) | **PASS** | Board owners can perform all editing actions |
| 14 (TC_AUTH_014) | **PASS** | Permission checks handle database outages safely without crashing |
| 15 (TC_AUTH_015) | **PASS** | Edge guards handle unknown role comparisons, key length mismatch, and missing boardId param |
| 16 (TC_BL_001) | **PASS** | New boards and items always generate unique IDs |
| 17 (TC_BL_002) | **PASS** | Blank boards get a readable "Untitled - date/time" name by default |
| 18 (TC_BL_003) | **PASS** | Long note text is shortened cleanly for activity history logs |
| 19 (TC_BL_004) | **PASS** | Bounding boxes calculate accurately for boxes, arrows, and rotated shapes |
| 20 (TC_BL_005) | **PASS** | Frames stay in the background while shapes sit in the middle and arrows stay on top |
| 21 (TC_BL_006) | **PASS** | Layer reordering safely does nothing when nothing is selected or command is invalid |
| 22 (TC_BL_007) | **PASS** | Bring to Front, Forward, Backward, and Send to Back reorder single and multi-selected items |
| 23 (TC_BL_008) | **PASS** | Flipping a connector arrow reverses its direction horizontally or vertically |
| 24 (TC_BL_009) | **PASS** | Flipping a frame mirrors the frame and all shapes/arrows inside it together |
| 25 (TC_BL_010) | **PASS** | Flipping works on rotated frames and ignores invalid directions |
| 26 (TC_BL_011) | **PASS** | Layer stack list displays items in exact front-to-back visual order |
| 27 (TC_BL_012) | **PASS** | Hidden-object detector spots shapes completely covered by larger items |
| 28 (TC_BL_013) | **PASS** | Bringing a hidden item forward removes its hidden warning immediately |
| 29 (TC_BL_014) | **PASS** | Geometry and mirror helpers guard null inputs, nested frames, and vertical connector children |
| 30 (TC_CANVAS_001) | **PASS** | geometry.js clamps zoom, round-trips screen/world & rotated local coords, and computes rotated bounds |
| 31 (TC_CANVAS_002) | **PASS** | hit-testing.js detects resize, rotate & connector endpoint handles and blocks read-only viewers |
| 32 (TC_CANVAS_003) | **PASS** | hit-testing.js orders hits connector -> shape -> frame and respects ellipse/frame-title geometry |
| 33 (TC_CANVAS_004) | **PASS** | layers-stack.js computes front/forward/backward/back zIndex updates per tier without mixing tiers |
| 34 (TC_CANVAS_005) | **PASS** | layers-stack.js detects objects fully hidden under opaque shapes and ignores transparent text/frames |
| 35 (TC_CLIENT_001) | **PASS** | Undo and Redo actions revert and replay canvas changes accurately |
| 36 (TC_CLIENT_002) | **PASS** | Undo history keeps the configured step limit and clears old redo steps on new edits |
| 37 (TC_CLIENT_003) | **PASS** | If an Undo action fails (e.g. offline), the step is safely kept so the user can retry |
| 38 (TC_CLIENT_004) | **PASS** | Ctrl+Z / Ctrl+Y trigger canvas Undo/Redo but pause while typing inside text boxes |
| 39 (TC_CLIENT_005) | **PASS** | Browser saves, reads, and clears the tab login token in sessionStorage |
| 40 (TC_CLIENT_006) | **PASS** | Browser automatically sends the user login token on API requests |
| 41 (TC_CLIENT_007) | **PASS** | Server error messages (like permission denied) are surfaced clearly to the UI |
| 42 (TC_CLIENT_008) | **PASS** | Unexpected non-JSON gateway errors fall back cleanly without crashing the browser |
| 43 (TC_CLIENT_009) | **PASS** | Offline inline editor closes cleanly on Done or box switch without keeping old selection |
| 44 (TC_M4_001) | **PASS** | seedRoomDocFromDb restores fast from compacted snapshot + newer updates and falls back safely |
| 45 (TC_M4_002) | **PASS** | compactBoard persists merged snapshot, prunes deltas, and resets active room counters |
| 46 (TC_M4_003) | **PASS** | createBoardVersion, getBoardVersionHistory, and pruneOldVersions enforce cap cleanly |
| 47 (TC_M4_004) | **PASS** | restoreBoardVersion handles 404/422, creates safety backup, and broadcasts live room delta |
| 48 (TC_M4_005) | **PASS** | 2,000-object Yjs snapshot encode/decode/seed completes under 2,000ms and pan skips O(N^2) occlusion |
| 49 (TC_M4_006) | **PASS** | flushRoom automatically compacts snapshot at the 40-update threshold and resets counters |
| 50 (TC_M4_007) | **PASS** | M4 HTTP routes enforce 401/403 RBAC across viewer, commenter, editor, and owner roles |
| 51 (TC_M4_008) | **PASS** | History drawer hides Save/Restore controls in read-only mode and renders labels via textContent |
| 52 (TC_M4_009) | **PASS** | Post-restore edits survive server restart with continuous Yjs vector clocks and pendingStructs fallback |
| 53 (TC_CLIENT_RT_001) | **PASS** | Browser Yjs bundle loads cleanly and applies server sync and remote deltas |
| 54 (TC_CLIENT_RT_002) | **PASS** | Ctrl+Z / Undo only reverts local user edits and leaves remote collaborator objects untouched |
| 55 (TC_CLIENT_RT_003) | **PASS** | Local edits made offline queue cleanly and flush automatically on WebSocket reconnect |
| 56 (TC_CLIENT_RT_004) | **PASS** | Batch mutations and style patches apply atomically and revert in one undo step |
| 57 (TC_CLIENT_RT_005) | **PASS** | Pre-sync seed does not drop edits on server and Undo/Redo deltas sync cleanly |
| 58 (TC_CLIENT_RT_006) | **PASS** | Client forwards live access updates/revocations and stops reconnecting after close code 4003 |
| 59 (TC_CLIENT_RT_007) | **PASS** | Browser offline event, pong watchdog timeout, and unacked requeue preserve edits across reconnect |
| 60 (TC_CLIENT_RT_008) | **PASS** | Offline queue persists across tab reload in localStorage and clears after yjs:ack or 4003 |
| 61 (TC_CLIENT_RT_009) | **PASS** | Offline queue tolerates corrupted storage/quota errors and isolates queues per board |
| 62 (TC_CLIENT_RT_010) | **PASS** | Concurrent offline vs online edits to the same text key converge to one identical value |
| 63 (TC_CRDT_001) | **PASS** | CRDT sanitizer enforces allowed shapes, clamps dimensions, and strips unsafe colors |
| 64 (TC_CRDT_002) | **PASS** | Lazy room seeds Y.Doc from DB rows and evicts idle rooms cleanly after last user disconnects |
| 65 (TC_CRDT_003) | **PASS** | Concurrent field edits from two editors merge cleanly and converge to identical state |
| 66 (TC_CRDT_004) | **PASS** | Server blocks viewer/commenter writes and prevents non-owner editors from renaming the board |
| 67 (TC_CRDT_005) | **PASS** | Dirty CRDT upserts, deletes, and background edits flush transactionally to MySQL |
| 68 (TC_CRDT_006) | **PASS** | REST mutations propagate into active Yjs rooms and broadcast deltas to connected sockets |
| 69 (TC_CRDT_007) | **PASS** | Live access updates immediately enforce new role on active sockets and disconnect removed users |
| 70 (TC_SHARE_001) | **PASS** | Share service updates active link roles and notifies live room on member role change, removal, and link upgrade |
| 71 (TC_CRDT_008) | **PASS** | realtime.sync covers fallback sanitization, meta.name DB flush, empty flush, and rollback re-queue on SQL error |
| 72 (TC_CRDT_009) | **PASS** | 12 concurrent editors and offline/reconnect edits merge cleanly without conflicts |
| 73 (TC_CRDT_010) | **PASS** | Realtime WebSocket creates, edits, deletes, and background updates record activity logs |
| 74 (TC_CRDT_011) | **PASS** | Duplicate rename guard, replacement field diffing, and pre-eviction flush preserve state and logs |
| 75 (TC_WS_001) | **PASS** | WebSocket path parser and token extractor accept valid routes/tokens and reject malformed paths |
| 76 (TC_WS_002) | **PASS** | WebSocket upgrade rejects missing, unknown, or expired login tokens with HTTP 401 |
| 77 (TC_WS_003) | **PASS** | WebSocket upgrade rejects signed-in users who are not members of the board with HTTP 403 |
| 78 (TC_WS_004) | **PASS** | WebSocket upgrade rejects unknown WebSocket routes cleanly with HTTP 404 |
| 79 (TC_WS_005) | **PASS** | Authorized collaborators connect with server-verified role and clean up empty rooms on leave |
| 80 (TC_WS_006) | **PASS** | WebSocket gateway answers ping keepalives and returns ws:error on malformed frames without crashing |
| 81 (TC_WS_007) | **PASS** | realtime.auth handles malformed URI encoding, missing tokens/req, and invalid DB role strings |
| 82 (TC_WS_008) | **PASS** | WebSocket gateway rejects connections past maxClientsPerBoard with HTTP 503 |
| 83 (TC_WS_009) | **PASS** | WebSocket gateway rejects binary/type-less frames with ws:error and answers yjs:sync-request |
| 84 (TC_WS_010) | **PASS** | Revoking board access closes ALL open tabs for that user with code 4003 without affecting peers |
| 85 (TC_PRES_001) | **PASS** | Presence sanitizer clamps cursor coordinates, rejects invalid values, and allowlists tools |
| 86 (TC_PRES_002) | **PASS** | WebSocket gateway relays presence:state, presence:join, presence:cursor, and presence:leave across collaborators |
| 87 (TC_PRES_003) | **PASS** | Browser presence client deduplicates multi-tab avatars and hides stale remote cursors |
| 88 (TC_PRES_004) | **PASS** | Sanitizer and WS gateway relay presence:selection for editors and block selection spoofing from viewers |
| 89 (TC_PRES_005) | **PASS** | Browser presence client aggregates remote editors per object, clears on role downgrade, and draws badges cleanly |
| 90 (TC_PRES_006) | **PASS** | Presence sanitizer and tracker enforce null/missing-room guards, 50-item selection cap, and multi-connection leave |
| 91 (TC_PRES_007) | **PASS** | Sanitizer, WS gateway, and browser presence relay live object drag transforms and block viewer spoofing |
| 92 (TC_SVC_001) | **PASS** | errorMiddleware returns safe 500 JSON without leaking internal stack traces |
| 93 (TC_SVC_002) | **PASS** | auth.service validates signup/login, blocks duplicate email & bad password, and logs out cleanly |
| 94 (TC_SVC_003) | **PASS** | workspace.service enforces non-empty names, owner-only rename/delete & keeps last workspace |
| 95 (TC_SVC_004) | **PASS** | board.service enforces workspace access, template lookup, rename/move, bgColor hex & delete |
| 96 (TC_SVC_005) | **PASS** | object.service validates create/update/delete/batch and zeroes connector rotation |
| 97 (TC_SVC_006) | **PASS** | eval.service blocks requests when ENABLE_EVAL_HOOKS is off and provisions 4 role tokens when enabled |
| 98 (TC_VAL_001) | **PASS** | Only the 7 supported whiteboard shapes are accepted and unsafe types are blocked |
| 99 (TC_VAL_002) | **PASS** | Only the 5 supported fonts are accepted and unknown fonts fall back safely |
| 100 (TC_VAL_003) | **PASS** | Every whiteboard shape type has full default colors, sizes, and text styles |
| 101 (TC_VAL_004) | **PASS** | Canvas positions allow scrolling into negative space while clamping extreme values |
| 102 (TC_VAL_005) | **PASS** | Shape sizes stay within safe limits while connector arrows can point any direction |
| 103 (TC_VAL_006) | **PASS** | Rotation angles stay cleanly within 0 to 359 degrees |
| 104 (TC_VAL_007) | **PASS** | Font size controls and +/- buttons stay within 10px to 96px |
| 105 (TC_VAL_008) | **PASS** | Color settings accept hex colors and block harmful script or CSS text |
| 106 (TC_VAL_009) | **PASS** | Horizontal and vertical text alignment options reject unsupported values |
| 107 (TC_VAL_010) | **PASS** | Bold, italic, and flip flags convert cleanly between database numbers and booleans |
| 108 (TC_VAL_011) | **PASS** | Layer stack numbers stay within safe integer bounds |
| 109 (TC_VAL_012) | **PASS** | Board templates parse safely even when empty or formatted differently by MySQL/MariaDB |

## Set 3 — Database Schema & Security Audits (8 Checks)

Verifies all 14 MySQL tables, foreign keys, starter templates, safe env configuration, and SQL injection protection.

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (TC_DB_001) | **PASS** | All 14 required database tables are declared in schema.sql |
| 2 (TC_DB_002) | **PASS** | Database setup script is clean for fresh installs (zero ALTER TABLE statements) |
| 3 (TC_DB_003) | **PASS** | Board background and all 12 object styling/layer columns exist in schema.sql |
| 4 (TC_DB_004) | **PASS** | Foreign keys protect linked boards, members, objects, and audit history |
| 5 (TC_DB_005) | **PASS** | All 3 starter board templates contain valid JSON and allowed whiteboard shapes |
| 6 (TC_DB_006) | **PASS** | Database credentials load from environment variables with low-memory pool limit (5) |
| 7 (TC_DB_007) | **PASS** | Automated grading endpoint stays locked (403) unless ENABLE_EVAL_HOOKS is enabled |
| 8 (TC_DB_008) | **PASS** | All SQL queries use safe parameters to prevent SQL injection attacks |

## Set 4 — Live Server, Database & Multi-User Role Checks (9 Feature Groups)

Executed live against http://localhost:3000 with MySQL.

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

## Core Module Code Coverage

| File | Lines Covered | Branches Covered | Functions Covered |
| --- | --- | --- | --- |
| `src/constants/board.constants.js` | 100.00% | 100.00% | 100.00% |
| `src/middleware/auth.middleware.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/realtime/realtime.auth.js` | 100.00% | 100.00% | 100.00% |
| `src/modules/realtime/realtime.presence.js` | 100.00% | 98.11% | 100.00% |
| `src/modules/realtime/realtime.sync.js` | 100.00% | 100.00% | 100.00% |
| `src/utils/board-geometry.js` | 100.00% | 97.12% | 100.00% |
| `src/utils/crypto.js` | 100.00% | 91.30% | 100.00% |
| `src/utils/format.js` | 100.00% | 100.00% | 100.00% |
| `src/utils/validation.js` | 100.00% | 98.80% | 100.00% |
