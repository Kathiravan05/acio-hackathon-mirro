# Mirro — Automated Test Report

**Run Date:** Dec 25, 2026, 7:16:31 PM

## Overall Summary

| Metric | Value |
| --- | --- |
| Total Checks | **85** |
| Passed | **85** |
| Failed | **0** |
| Skipped | **0** |
| Line Coverage (Core Backend Modules) | **100.00%** |
| Function Coverage (Core Backend Modules) | **100.00%** |
| Branch Coverage (Core Backend Modules) | **93.77%** |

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

## Set 2 — Accounts, Input Safety, Geometry & Browser Undo Checks (47 Checks)

Verifies login security, permission middleware, input sanitization, layer ordering, and browser Undo/Redo.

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
| 15 (TC_BL_001) | **PASS** | New boards and items always generate unique IDs |
| 16 (TC_BL_002) | **PASS** | Blank boards get a readable "Untitled - date/time" name by default |
| 17 (TC_BL_003) | **PASS** | Long note text is shortened cleanly for activity history logs |
| 18 (TC_BL_004) | **PASS** | Bounding boxes calculate accurately for boxes, arrows, and rotated shapes |
| 19 (TC_BL_005) | **PASS** | Frames stay in the background while shapes sit in the middle and arrows stay on top |
| 20 (TC_BL_006) | **PASS** | Layer reordering safely does nothing when nothing is selected or command is invalid |
| 21 (TC_BL_007) | **PASS** | Bring to Front, Forward, Backward, and Send to Back reorder single and multi-selected items |
| 22 (TC_BL_008) | **PASS** | Flipping a connector arrow reverses its direction horizontally or vertically |
| 23 (TC_BL_009) | **PASS** | Flipping a frame mirrors the frame and all shapes/arrows inside it together |
| 24 (TC_BL_010) | **PASS** | Flipping works on rotated frames and ignores invalid directions |
| 25 (TC_BL_011) | **PASS** | Layer stack list displays items in exact front-to-back visual order |
| 26 (TC_BL_012) | **PASS** | Hidden-object detector spots shapes completely covered by larger items |
| 27 (TC_BL_013) | **PASS** | Bringing a hidden item forward removes its hidden warning immediately |
| 28 (TC_CLIENT_001) | **PASS** | Undo and Redo actions revert and replay canvas changes accurately |
| 29 (TC_CLIENT_002) | **PASS** | Undo history keeps the configured step limit and clears old redo steps on new edits |
| 30 (TC_CLIENT_003) | **PASS** | If an Undo action fails (e.g. offline), the step is safely kept so the user can retry |
| 31 (TC_CLIENT_004) | **PASS** | Ctrl+Z / Ctrl+Y trigger canvas Undo/Redo but pause while typing inside text boxes |
| 32 (TC_CLIENT_005) | **PASS** | Browser saves, reads, and clears the tab login token in sessionStorage |
| 33 (TC_CLIENT_006) | **PASS** | Browser automatically sends the user login token on API requests |
| 34 (TC_CLIENT_007) | **PASS** | Server error messages (like permission denied) are surfaced clearly to the UI |
| 35 (TC_CLIENT_008) | **PASS** | Unexpected non-JSON gateway errors fall back cleanly without crashing the browser |
| 36 (TC_VAL_001) | **PASS** | Only the 7 supported whiteboard shapes are accepted and unsafe types are blocked |
| 37 (TC_VAL_002) | **PASS** | Only the 5 supported fonts are accepted and unknown fonts fall back safely |
| 38 (TC_VAL_003) | **PASS** | Every whiteboard shape type has full default colors, sizes, and text styles |
| 39 (TC_VAL_004) | **PASS** | Canvas positions allow scrolling into negative space while clamping extreme values |
| 40 (TC_VAL_005) | **PASS** | Shape sizes stay within safe limits while connector arrows can point any direction |
| 41 (TC_VAL_006) | **PASS** | Rotation angles stay cleanly within 0 to 359 degrees |
| 42 (TC_VAL_007) | **PASS** | Font size controls and +/- buttons stay within 10px to 96px |
| 43 (TC_VAL_008) | **PASS** | Color settings accept hex colors and block harmful script or CSS text |
| 44 (TC_VAL_009) | **PASS** | Horizontal and vertical text alignment options reject unsupported values |
| 45 (TC_VAL_010) | **PASS** | Bold, italic, and flip flags convert cleanly between database numbers and booleans |
| 46 (TC_VAL_011) | **PASS** | Layer stack numbers stay within safe integer bounds |
| 47 (TC_VAL_012) | **PASS** | Board templates parse safely even when empty or formatted differently by MySQL/MariaDB |

## Set 3 — Database Schema & Security Audits (8 Checks)

Verifies all 11 MySQL tables, foreign keys, starter templates, safe env configuration, and SQL injection protection.

| # | Status | What Was Checked |
| --- | --- | --- |
| 1 (TC_DB_001) | **PASS** | All 11 required database tables are declared in schema.sql |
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
| `src/middleware/auth.middleware.js` | 100.00% | 93.75% | 100.00% |
| `src/utils/board-geometry.js` | 100.00% | 93.02% | 100.00% |
| `src/utils/crypto.js` | 100.00% | 91.67% | 100.00% |
| `src/utils/format.js` | 100.00% | 100.00% | 100.00% |
| `src/utils/validation.js` | 100.00% | 94.94% | 100.00% |
