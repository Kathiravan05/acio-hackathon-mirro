# Mirro — API Reference

Complete REST and page-route specification derived directly from `src/app.js` and `src/modules/*`.

- **Base URL:** `http://localhost:3000` (configurable via `PORT` in `.env`)
- **Authentication Header:** `Authorization: Bearer <token>`
- **Content-Type:** `application/json` (Express body cap: `1mb`)
- **Board Role Hierarchy:** `viewer (1) < commenter (2) < editor (3) < owner (4)`

---

## 1. Clean HTML Page Routes (`src/app.js`)

| Method | URL | Auth | Response |
| --- | --- | --- | --- |
| `GET` | `/` | Public | `302` redirect to `/login` |
| `GET` | `/login` | Public | Serves `public/login.html` |
| `GET` | `/signup` | Public | Serves `public/signup.html` |
| `GET` | `/dashboard` | Public HTML (client checks `sessionStorage` token) | Serves `public/dashboard.html` |
| `GET` | `/board/:boardId` | Public HTML (client checks token + `/access`) | Serves `public/board.html` |
| `GET` | `/share/:token` | Public HTML | Serves `public/share.html` |

---

## 2. Health & Evaluation

### `GET /api/health`
- **Purpose:** Verify server liveness and inspect eval hook status.
- **Auth:** Public.
- **200 OK:**
  ```json
  { "ok": true, "evalHooksEnabled": false }
  ```

### `POST /api/eval/session`
- **Purpose:** Provision a temporary eval board with 4 role-scoped users and Bearer tokens (`owner`, `editor`, `commenter`, `viewer`).
- **Auth / Guard:** Public route gated by `ENABLE_EVAL_HOOKS === 'true'`.
- **201 Created:**
  ```json
  {
    "board_id": "b_a1b2c3d4e5f6",
    "owner_token": "...",
    "editor_token": "...",
    "commenter_token": "...",
    "viewer_token": "..."
  }
  ```
- **403 Forbidden (default when `ENABLE_EVAL_HOOKS=false`):** `{ "error": "Eval hooks are disabled." }`

---

## 3. Authentication (`/api/auth/*`)

### `POST /api/auth/register` (alias `POST /api/auth/signup`)
- **Purpose:** Create a new user account, generate a 7-day Bearer session, ensure a `Personal` workspace, and record `auth.signup` in `user_audit_logs`.
- **Auth:** Public.
- **Request Body:** `{ "name": "Ava", "email": "ava@example.com", "password": "secret123" }`
- **Validation Rules:** `name` trimmed (1..120 chars), `email` trimmed/lowercased and contains `@`, `password` min length `6`.
- **201 Created:**
  ```json
  {
    "token": "<base64url-token>",
    "user": { "id": "u_...", "name": "Ava", "email": "ava@example.com", "color": "#2563EB" }
  }
  ```
- **Errors:** `400` validation failure, `409` `{ "error": "An account with this email already exists." }`

### `POST /api/auth/login`
- **Purpose:** Verify credentials using salted `scrypt` + `crypto.timingSafeEqual` and issue a 7-day session token. Records `auth.login` or `auth.login_failed`.
- **Auth:** Public.
- **Request Body:** `{ "email": "ava@example.com", "password": "secret123" }`
- **200 OK:** `{ "token": "<base64url-token>", "user": { "id": "u_...", "name": "Ava", "email": "ava@example.com", "color": "#2563EB" } }`
- **Errors:** `400` missing fields, `401` `{ "error": "Invalid email or password." }`

### `POST /api/auth/logout`
- **Purpose:** Delete current hashed session row from `sessions` and audit `auth.logout`.
- **Auth:** `requireAuth` (`Authorization: Bearer <token>`).
- **200 OK:** `{ "ok": true }`
- **Errors:** `401` missing/invalid/expired token.

### `GET /api/auth/me`
- **Purpose:** Return the authenticated user, their workspaces (auto-creating `Personal` if none), and accessible boards.
- **Auth:** `requireAuth`.
- **200 OK:** `{ "user": {...}, "workspaces": [...], "boards": [...] }`

---

## 4. Workspaces (`/api/workspaces*`)

### `GET /api/workspaces`
- **Purpose:** List workspaces where user is a member; automatically creates `Personal` if empty and backfills unassigned owned boards.
- **Auth:** `requireAuth`.
- **200 OK:** `{ "workspaces": [{ "id": "ws_...", "name": "Personal", "ownerId": "u_...", "role": "owner", "boardCount": 2 }] }`

### `POST /api/workspaces`
- **Purpose:** Create a new workspace owned by the user.
- **Auth:** `requireAuth`.
- **Request Body:** `{ "name": "Product Design" }` (trimmed, non-empty, max 120 chars).
- **201 Created:** `{ "workspace": { "id": "ws_...", "name": "Product Design", "ownerId": "u_...", "role": "owner", "boardCount": 0 } }`
- **Errors:** `400` `{ "error": "Workspace name is required." }`

### `PATCH /api/workspaces/:workspaceId`
- **Purpose:** Rename an owned workspace.
- **Auth:** `requireAuth` (workspace `owner` check in service).
- **Request Body:** `{ "name": "Engineering" }`
- **200 OK:** `{ "ok": true, "workspace": { "id": "ws_...", "name": "Engineering" } }`
- **Errors:** `400` empty name, `403` non-owner, `404` workspace not found.

### `DELETE /api/workspaces/:workspaceId`
- **Purpose:** Transactionally move all boards in the target workspace into another owned workspace, then delete the workspace. Prevents deleting the user's last remaining workspace.
- **Auth:** `requireAuth` (workspace `owner` check in service).
- **200 OK:** `{ "ok": true, "fallbackWorkspaceId": "ws_..." }`
- **Errors:** `400` last workspace (`"You must keep at least one workspace."`), `403` non-owner, `404` not found.

---

## 5. Templates (`/api/templates`)

### `GET /api/templates`
- **Purpose:** Return all active MySQL templates (`is_active = 1`), ordered by `sort_order ASC, name ASC`.
- **Auth:** `requireAuth`.
- **200 OK:** `{ "templates": [{ "id": "sprint-retro", "name": "Sprint Retrospective", "description": "...", "category": "Agile", "objects": [...] }] }`

---

## 6. Boards (`/api/boards*`)

### `GET /api/boards`
- **Purpose:** List accessible boards with `role`, `objectCount`, `sharedByName`/`sharedByEmail`, and privacy-guarded `workspaceName` (`null` for non-members of the owner's workspace).
- **Auth:** `requireAuth`.
- **200 OK:** `{ "boards": [...] }`

### `POST /api/boards`
- **Purpose:** Create a blank board (defaulting to `Untitled - <date time>`) or clone starter objects from an active `templateId` inside a MySQL transaction.
- **Auth:** `requireAuth`.
- **Request Body:** `{ "name": "Q3 Roadmap", "templateId": "sprint-retro", "workspaceId": "ws_..." }` (all fields optional).
- **201 Created:** `{ "board": { "id": "b_...", "name": "...", "workspaceId": "ws_...", "workspaceName": "Personal", "role": "owner", "objectCount": 3 } }`
- **Errors:** `403` unauthorized `workspaceId`, `404` inactive/missing `templateId`.

### `PATCH /api/boards/:boardId`
- **Purpose:** Rename a board and/or move it to another workspace the owner belongs to.
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **Request Body:** `{ "name": "New Title", "workspaceId": "ws_..." }` (at least one valid field required; empty `name` falls back to `Untitled - <date time>`).
- **200 OK:** `{ "ok": true, "board": { "id": "b_...", "name": "...", "workspaceId": "ws_...", "workspaceName": "..." } }`
- **Errors:** `400` no valid fields, `403` non-owner or no workspace access, `404` board not found.

### `PATCH /api/boards/:boardId/background`
- **Purpose:** Update the board's canvas background color (`boards.bg_color`).
- **Auth:** `requireAuth` + `requireBoardRole('editor')`.
- **Request Body:** `{ "bgColor": "#1E293B" }` (must match `/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/`).
- **200 OK:** `{ "ok": true, "bgColor": "#1E293B" }`
- **Errors:** `400` invalid hex, `403` insufficient board role.

### `DELETE /api/boards/:boardId`
- **Purpose:** Delete board (cascading members, objects, share links, board activity logs) and record `board.deleted` in `user_audit_logs`.
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **200 OK:** `{ "ok": true }`

---

## 7. Board Objects (`/api/boards/:boardId/objects*`)

### `GET /api/boards/:boardId/objects`
- **Purpose:** Retrieve all board objects ordered by `z_index ASC, created_at ASC, id ASC`.
- **Auth:** `requireAuth` + `requireBoardRole('viewer')`.
- **200 OK:** `{ "objects": [{ "id": "obj_...", "boardId": "b_...", "type": "sticky", "x": 80, "y": 80, "w": 220, "h": 180, "text": "...", "color": "#FEF08A", "rotation": 0, "textColor": "#0F172A", "fontFamily": "sans", "fontSize": 0, "isBold": false, "isItalic": false, "bgColor": "", "flipX": false, "flipY": false, "textAlign": "", "textVAlign": "", "zIndex": 0 }] }`

### `POST /api/boards/:boardId/objects`
- **Purpose:** Create one of the 7 supported object types (`sticky`, `rect`, `ellipse`, `halfcircle`, `text`, `connector`, `frame`).
- **Auth:** `requireAuth` + `requireBoardRole('editor')`.
- **Validation Rules:**
  - `type` must be in `ALLOWED_TYPES` (`400` if provided & invalid; defaults to `sticky`).
  - `fontFamily` must be in `sans|serif|mono|rounded|hand` (`400` if invalid).
  - `textAlign` (`''|left|center|right`) and `textVAlign` (`''|top|middle|bottom`) must be valid (`400` if invalid).
  - `x`/`y` clamped `[-100000, 100000]`; `w`/`h` clamped per type (`connector` keeps signed deltas); `zIndex` defaults to `MAX(z_index) + 1`.
- **201 Created:** `{ "id": "obj_...", "object": { ... } }`

### `PATCH /api/boards/:boardId/objects/:id`
- **Purpose:** Partial update of geometry, text, color, rotation, font styling, highlight background, mirror flags, alignment, `zIndex`, or `type`.
- **Auth:** `requireAuth` + `requireBoardRole('editor')`.
- **200 OK:** `{ "ok": true, "object": { ...updatedObject } }`
- **Errors:** `400` invalid style enum or no valid fields, `403` insufficient role, `404` `{ "error": "Object not found." }`.

### `POST /api/boards/:boardId/objects/batch`
- **Purpose:** Atomically apply up to 500 object updates and up to 500 object deletions inside a single MySQL transaction (used for multi-select moves, frame mirrors, layer reordering, and Undo/Redo).
- **Auth:** `requireAuth` + `requireBoardRole('editor')`.
- **Request Body:** `{ "updates": [{ "id": "obj_...", "x": 120, "zIndex": 4 }], "deleteIds": ["obj_old"] }`
- **Validation Rules:** Rejects empty `{}` (`400`), arrays `> 500` (`400`), or invalid `type`/`fontFamily`/`textAlign`/`textVAlign` upfront before opening a DB connection (`400`).
- **200 OK:** `{ "ok": true, "updated": 1, "deleted": 1 }`

### `DELETE /api/boards/:boardId/objects/:id`
- **Purpose:** Delete a single board object and write `object.deleted` to `activity_logs`.
- **Auth:** `requireAuth` + `requireBoardRole('editor')`.
- **200 OK:** `{ "ok": true }`
- **Errors:** `404` `{ "error": "Object not found." }`.

---

## 8. Sharing & Collaborators

### `GET /api/boards/:boardId/access`
- **Purpose:** Fetch board members (with `invited_by` attribution) and active non-expired share links (only populated when `req.boardRole === 'owner'`).
- **Auth:** `requireAuth` + `requireBoardRole('viewer')`.
- **200 OK:** `{ "role": "owner", "members": [...], "shareLinks": [...] }`

### `POST /api/boards/:boardId/members`
- **Purpose:** Invite an existing registered user by email or update their non-owner role (`editor`, `commenter`, `viewer`), immediately updating any open WebSocket connections for that user (`access:updated` + `presence:role`).
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **Request Body:** `{ "email": "teammate@example.com", "role": "editor" }`
- **200 OK:** `{ "members": [...] }`
- **Errors:** `400` invalid email/role or attempting to change owner role, `404` unregistered email.

### `DELETE /api/boards/:boardId/members/:userId`
- **Purpose:** Remove a non-owner collaborator from the board, immediately sending `access:revoked` and closing active WebSocket tabs for that user (code `4003`).
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **200 OK:** `{ "members": [...] }`
- **Errors:** `400` cannot remove board owner, `404` member not found.

### `POST /api/boards/:boardId/share-links`
- **Purpose:** Generate an expiring invite token (`1..90` days, default `14`) for `editor`, `commenter`, or `viewer`.
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **Request Body:** `{ "role": "viewer", "expiresInDays": 14 }`
- **201 Created:** `{ "shareLink": { "token": "...", "role": "viewer", "expiresAt": 1799999999999 } }`
- **Errors:** `400` invalid role.

### `PATCH /api/boards/:boardId/share-links/:token`
- **Purpose:** Update the access role (`editor`, `commenter`, or `viewer`) of an active, unexpired invite link without revoking or recreating its token.
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **Request Body:** `{ "role": "editor" }`
- **200 OK:** `{ "shareLinks": [...] }`
- **Errors:** `400` invalid role, `404` `{ "error": "Share link not found or has expired." }`.

### `DELETE /api/boards/:boardId/share-links/:token`
- **Purpose:** Revoke an active invite link.
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **200 OK:** `{ "ok": true }`
- **Errors:** `404` `{ "error": "Share link not found." }`.

### `GET /api/share/:token`
- **Purpose:** Preview non-sensitive invite metadata (`boardName`, `role`, `expiresAt`, `sharedByName`) before login or acceptance.
- **Auth:** Public.
- **200 OK:** `{ "boardName": "Sprint Retro", "role": "editor", "expiresAt": 1799999999999, "sharedByName": "Ava" }`
- **Errors:** `404` `{ "error": "This invite link is invalid or has expired." }`.

### `POST /api/share/:token/join`
- **Purpose:** Add signed-in user to board (or upgrade their role without ever downgrading a higher existing role, notifying open sockets live on upgrade).
- **Auth:** `requireAuth`.
- **200 OK:** `{ "boardId": "b_...", "role": "editor" }`
- **Errors:** `404` invalid or expired link.

---

## 9. Activity & Private Audit Logs

### `GET /api/boards/:boardId/logs?limit=50`
- **Purpose:** Return newest shared activity logs for the board (`limit` clamped `1..200`, default `50`).
- **Auth:** `requireAuth` + `requireBoardRole('viewer')`.
- **200 OK:** `{ "logs": [{ "id": "act_...", "boardId": "b_...", "userId": "u_...", "userName": "Ava", "userColor": "#2563EB", "action": "object.added", "details": "...", "createdAt": 1799999999999 }] }`

### `GET /api/audit-logs?limit=50`
- **Purpose:** Return private account-wide audit logs strictly filtered to `req.user.id` (`limit` clamped `1..200`, default `50`).
- **Auth:** `requireAuth`.
- **200 OK:** `{ "logs": [{ "id": "aud_...", "boardId": "b_..." | null, "boardName": "..." | null, "action": "auth.login", "details": "Signed in", "createdAt": 1799999999999 }] }`

---

## 10. Real-Time WebSocket Gateway (`M3`)

### `WS /ws/boards/:boardId`
- **Purpose:** Upgrade an authenticated session onto a board collaboration socket sharing port `3000` with Express.
- **Auth:** Session token via `Authorization: Bearer <token>` header or `?token=<token>` query parameter (validated against SHA-256 `sessions` + `board_members` role lookup before completing upgrade).
- **Upgrade Errors:**
  - `401 Unauthorized` — missing, unknown, or expired session token.
  - `403 Forbidden` — signed-in user is not a member of `:boardId`.
  - `404 Not Found` — invalid or non-board `/ws/*` path.
  - `503 Service Unavailable` — board room reached `maxClientsPerBoard` (`64`).
- **Initial Server Frame (`ws:connected`):**
  ```json
  {
    "type": "ws:connected",
    "connectionId": "ws_...",
    "boardId": "b_...",
    "role": "editor",
    "canEdit": true,
    "user": { "id": "u_...", "name": "Ava", "color": "#2563EB" },
    "serverTime": 1799999999999
  }
  ```
- **Keepalive & Offline Detection:** Browser sends `{ "type": "ping" }` every `10s` (with a `4s` `pong` timeout watchdog) plus `window` `offline`/`online` listeners; server answers `{ "type": "pong", "ts": ... }` and runs a `30s` WebSocket heartbeat.
- **CRDT Sync Frames:**
  - Server → Client `yjs:sync`: `{ "type": "yjs:sync", "boardId": "b_...", "role": "editor", "state": "<base64 Yjs state>" }` sent immediately on join (or on `{ "type": "yjs:sync-request" }`).
  - Client ↔ Server `yjs:update`: `{ "type": "yjs:update", "update": "<base64 Yjs delta>", "clientSeq"?: 1 }` — server verifies `role >= editor` (and `owner` for `meta.name`), applies CRDT merge, emits `{ "type": "yjs:ack", "clientSeq": 1 }` if `clientSeq` is present, broadcasts delta to room peers, and schedules transactional MySQL flush (`180ms` debounce + immediate flush on room drain).
  - Server → Client `yjs:ack`: `{ "type": "yjs:ack", "clientSeq": 1 }` — confirms commit so the client can safely clear its in-flight buffer (any unacknowledged updates are re-queued automatically on reconnect).
  - Server → Client `ws:error`: `{ "type": "ws:error", "code": "FORBIDDEN" | "INVALID_UPDATE" | "SYNC_ERROR", "error": "..." }`.
- **Presence Frames (ephemeral, in-memory only — never includes emails or tokens):**
  - Server → Client `presence:state`: `{ "type": "presence:state", "boardId": "b_...", "selfConnectionId": "ws_...", "users": [{ "connectionId": "ws_...", "userId": "u_...", "name": "Ava", "color": "#2563EB", "role": "editor", "tool": "select", "cursor": { "x": 120, "y": 80 } | null, "selectedIds": ["obj_1"], "editingId": "obj_1" | null, "transforms": [], "lastActive": 1799999999999 }] }` sent immediately after `ws:connected`.
  - Server → Room Peers `presence:join`: `{ "type": "presence:join", "boardId": "b_...", "user": { ...presenceEntry } }` broadcast when a collaborator connects.
  - Client → Server `presence:cursor`: `{ "type": "presence:cursor", "cursor": { "x": 420, "y": 180 } | null, "tool": "sticky" }` — client throttles emits to `35ms`; server clamps coordinates to `[-100000, 100000]`, allowlists `tool` (9 tools, defaulting to `select`), and broadcasts `{ "type": "presence:cursor", "connectionId": "ws_...", "userId": "u_...", "cursor": ..., "tool": ..., "updatedAt": ... }` to peers.
  - Client → Server `presence:selection`: `{ "type": "presence:selection", "selectedIds": ["obj_1"], "editingId": "obj_1" | null }` — emitted when selection or inline text editing starts/ends; server enforces `role >= editor` (forcing `[], null` for viewers), sanitizes/caps up to `50` object IDs, and broadcasts to peers so Canvas 2D draws color-coded dashed/solid outlines and `Name` / `Name · editing` badges.
  - Client → Server `presence:transform`: `{ "type": "presence:transform", "patches": [{ "id": "obj_1", "x": 240, "y": 160, "w": 220, "h": 180, "rotation": 0 }] }` — emitted every `32ms` while moving, resizing, or rotating objects and cleared (`patches: []`) right after final Yjs commit on release; server enforces `role >= editor` (forcing `[]` for viewers), sanitizes coordinates/rotations, and relays to peers so dragged objects move smoothly before mouse release.
  - Server → Room Peers `presence:role`: `{ "type": "presence:role", "userId": "u_...", "role": "editor" }` broadcast when a connected collaborator's role changes so avatar tooltips update live (and active selection/transform visuals clear immediately on downgrade to `viewer`).
  - Server → Room Peers `presence:leave`: `{ "type": "presence:leave", "boardId": "b_...", "connectionId": "ws_...", "userId": "u_..." }` broadcast on disconnect. Clients fade out idle remote cursors after `15s` and deduplicate multi-tab avatar badges per `userId`.
- **Live Access Control Frames:**
  - Server → Target User `access:updated`: `{ "type": "access:updated", "boardId": "b_...", "role": "editor", "canEdit": true }` sent when the owner changes their role (or on link upgrade), immediately updating `ws.clientMeta.role` and toggling edit tools in open tabs without refresh.
  - Server → Target User `access:revoked`: `{ "type": "access:revoked", "boardId": "b_...", "reason": "Your access to this board was removed." }` followed by WebSocket close `4003` (stops auto-reconnect and reveals Access Denied UI).
- **Comments Sync Frames (`M5`):**
  - Server → Room `comment:created` / `comment:updated` / `comment:deleted` / `comment:resolved`: live thread mutations broadcast to all open board tabs.
  - Server → Room `comment:reload`: `{ "type": "comment:reload", "boardId": "b_...", "reason": "restore" }` emitted after version restore commits so all connected tabs (including `viewer` tabs) refresh object-anchored comments and badges immediately without page reload.

### `WS /ws/notifications`
- **Purpose:** Lightweight per-user WebSocket channel for the Dashboard (`/dashboard`) so bell alerts and shared board changes arrive live without opening a board room or allocating Yjs RAM.
- **Auth:** Session token via `Authorization: Bearer <token>` header or `?token=<token>` query parameter (validated via `authenticateUserSocket` against SHA-256 `sessions` before completing upgrade).
- **Upgrade Errors:** `401 Unauthorized` — missing, unknown, or expired session token.
- **Keepalive & Errors:** Supports `{ "type": "ping" }` → `{ "type": "pong", "ts": ... }`; rejects invalid JSON/binary frames with `ws:error`.
- **Server → Client Frames:**
  - `ws:connected`: `{ "type": "ws:connected", "connectionId": "ws_...", "scope": "notifications", "user": { ... }, "serverTime": 1799999999999 }`
  - `notification:new`: `{ "type": "notification:new", "notification": { ... } }` — pushed live for `mention`, `comment_reply`, `board_invite`, and `role_updated`; Dashboard also refreshes **Shared with me** on `board_invite` / `role_updated`.
  - `boards:changed`: `{ "type": "boards:changed", "boardId": "b_...", "reason": "removed" }` — pushed when a user is removed from a board so the Dashboard updates live.

---

## 11. Persistence, Snapshots & Version History (`M4`)

### `GET /api/boards/:boardId/versions`
- **Purpose:** List saved version restore points (metadata only — omits binary Yjs blobs) and current compaction statistics.
- **Auth:** `requireAuth` + `requireBoardRole('viewer')`.
- **200 OK:**
  ```json
  {
    "versions": [
      {
        "id": "ver_...",
        "boardId": "b_...",
        "label": "Before review",
        "source": "manual",
        "objectCount": 42,
        "byteSize": 6120,
        "createdBy": "u_...",
        "createdByName": "Ava",
        "createdAt": 1799999999999
      }
    ],
    "compaction": {
      "hasSnapshot": true,
      "snapshotSeq": 12,
      "snapshotBytes": 5980,
      "snapshotObjects": 42,
      "pendingUpdates": 3,
      "pendingUpdateBytes": 840
    }
  }
  ```

### `POST /api/boards/:boardId/versions`
- **Purpose:** Save a manual (or auto) version checkpoint from the board's current live CRDT state. Automatically prunes old entries past `30` per board.
- **Auth:** `requireAuth` + `requireBoardRole('editor')`.
- **Request Body:** `{ "label": "Before review", "source": "manual" }` (both optional).
- **201 Created:** `{ "version": { "id": "ver_...", "boardId": "b_...", "label": "Before review", "source": "manual", "objectCount": 42, "byteSize": 6120, "createdBy": "u_...", "createdAt": 1799999999999 } }`

### `POST /api/boards/:boardId/versions/:versionId/restore`
- **Purpose:** Safely restore a saved version: validates/decodes blob first, saves an automatic pre-restore backup (`source: "restore"`), atomically updates MySQL via in-place upsert (`ON DUPLICATE KEY UPDATE`) + deleting removed object IDs (retaining `board_comments.object_id` foreign-key anchors), refreshes `boards`/`board_snapshots`, clears `board_updates`, broadcasts the restored Yjs state (`originUserId: "restore"`), and emits `comment:reload` (`reason: "restore"`) so all open tabs stay in sync.
- **Auth:** `requireAuth` + `requireBoardRole('editor')`.
- **200 OK:** `{ "ok": true, "restoredVersionId": "ver_...", "backupVersionId": "ver_...", "objectCount": 42, "boardName": "Sprint Board", "bgColor": "#F8FAFC" }`
- **Errors:** `404` `{ "error": "Version not found." }`, `422` `{ "error": "Saved version snapshot could not be decoded." }`.

### `POST /api/boards/:boardId/compact`
- **Purpose:** Manually compact all pending `board_updates` into a fresh `board_snapshots` blob and reset the active room's compaction counters.
- **Auth:** `requireAuth` + `requireBoardRole('owner')`.
- **200 OK:** `{ "ok": true, "compaction": { "boardId": "b_...", "seqNum": 17, "objectCount": 42, "byteSize": 6010, "prunedUpdates": 12 } }`

---

## 12. Comments, `@mentions` & In-App Notifications (M5)

### `GET /api/boards/:boardId/comments`
- **Purpose:** Lists all comments & replies on a board plus current `board_members` for `@mention` autocomplete.
- **Auth:** `requireAuth` + `requireBoardRole('viewer')` (all 4 board roles can read comments & `@mentions`).
- **200 OK:** `{ "comments": [...], "members": [{ "id", "name", "email", "color", "role" }] }`

### `POST /api/boards/:boardId/comments`
- **Purpose:** Creates an object-anchored comment (`objectId`), canvas-pinned comment (`anchorX`, `anchorY`), or thread reply (`parentId`). Supports `@all`/`@everyone` broadcast mentions (expanded to all other board members, excluding the author), strictly validates individual `@mentions` against `board_members`, blocks self-mentions, rejects ambiguous duplicate-name handles without email, broadcasts `comment:created` live over WebSocket, and sends private `mention` / `comment_reply` notifications (with `@all` alert title when `mentionedAll` is true).
- **Auth:** `requireAuth` + `requireBoardRole('commenter')` (`viewer` → `403`).
- **Body:** `{ "body": "Hey @ava@mirro.app check this", "objectId": "obj_1" | null, "anchorX": 120 | null, "anchorY": 240 | null, "parentId": "cmt_..." | null }`
- **201 Created:** `{ "comment": { ... } }`
- **Errors:** `400` empty/too-long body (`> 2000` chars), non-member mention (`{ "error": "User is not part of this board: @...", "invalidMentions": ["..."] }`), self-mention (`"You cannot mention yourself."`), or ambiguous duplicate-name handle (`"Multiple users share the name @... Please select them using their email address."`); `404` missing parent/object.

### `PATCH /api/boards/:boardId/comments/:commentId`
- **Purpose:** Edits comment text, re-validates `@mentions` (same `@all`/`@everyone`, non-member, self-mention, and duplicate-name rules), notifies only newly added mentions, and broadcasts `comment:updated`.
- **Auth:** `requireAuth` + `requireBoardRole('commenter')` (author or board `owner` only; others → `403`).
- **200 OK:** `{ "comment": { ... } }`

### `PATCH /api/boards/:boardId/comments/:commentId/resolve`
- **Purpose:** Resolves or reopens a root comment thread and broadcasts `comment:resolved`.
- **Auth:** `requireAuth` + `requireBoardRole('commenter')`.
- **Body:** `{ "resolved": true }`
- **200 OK:** `{ "comment": { ... } }`

### `DELETE /api/boards/:boardId/comments/:commentId`
- **Purpose:** Deletes a comment (or root thread + cascaded replies) and broadcasts `comment:deleted`.
- **Auth:** `requireAuth` + `requireBoardRole('commenter')` (author or board `owner` only; others → `403`).
- **200 OK:** `{ "ok": true, "commentId": "cmt_...", "parentId": null }`

### `GET /api/notifications`
- **Purpose:** Lists private notifications (`mention`, `comment_reply`, `board_invite`, `role_updated`) and unread count for the logged-in user only (`WHERE user_id = req.user.id`).
- **Auth:** `requireAuth`.
- **200 OK:** `{ "notifications": [...], "unreadCount": 2 }`

### `POST /api/notifications/:notificationId/read`
- **Purpose:** Marks one notification owned by the user as read.
- **Auth:** `requireAuth` (`404` if not found or owned by another user).
- **200 OK:** `{ "ok": true, "unreadCount": 1 }`

### `POST /api/notifications/read-all`
- **Purpose:** Marks all unread notifications owned by the user as read.
- **Auth:** `requireAuth`.
- **200 OK:** `{ "ok": true, "updated": 3, "unreadCount": 0 }`
