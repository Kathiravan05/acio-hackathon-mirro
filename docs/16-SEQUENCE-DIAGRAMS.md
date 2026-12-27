# 16 — Complete UML Sequence Diagrams

All diagrams use **GitHub-native Mermaid `sequenceDiagram` syntax** with simple participant IDs and plain labels for guaranteed rendering directly on GitHub. Every interaction maps to actual source code in this repository.

## Master Lifecycle Sequence Diagram

**Purpose:** End-to-end overview from login through board collaboration, persistence, and comments.  
**Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant Browser as Browser Client
    participant API as Express 5 API
    participant WS as WebSocket Gateway
    participant Room as Yjs Room Manager
    participant DB as MySQL

    User->>Browser: Sign in and open dashboard
    Browser->>API: POST /api/auth/login
    API->>DB: Verify scrypt hash and insert session
    API-->>Browser: 200 Bearer token and user
    Browser->>API: POST /api/workspaces and POST /api/boards
    API->>DB: Insert workspace board and board_members
    API-->>Browser: 201 board created
    Browser->>WS: Connect /ws/boards/:boardId
    WS->>DB: Single-query auth and RBAC check
    WS->>Room: Load or create board Yjs Doc
    Room->>DB: Read board_snapshots and board_updates
    WS-->>Browser: yjs sync full state and presence state
    User->>Browser: Edit sticky note on canvas
    Browser->>WS: yjs update delta with clientSeq
    WS->>Room: Sanitize and apply to Yjs Doc
    WS-->>Browser: yjs ack and broadcast to peers
    Room->>DB: Single-flight flush updates objects and snapshot
    User->>Browser: Post comment with mention
    Browser->>API: POST /api/boards/:boardId/comments
    API->>DB: Insert board_comments and notifications
    API->>WS: Broadcast comment created and notification new
```

---

## M1 — Authentication and Permissions

### SD-01: User Registration Sequence
- **Requirement:** M1 Auth
- **Purpose:** Register a new account with salted password hashing and initial session token.
- **Actors / Components:** User, `public/signup.html`, `auth.routes.js`, `auth.service.js`, `auth.model.js`, `crypto.js`, MySQL (`users`, `sessions`, `user_audit_logs`).
- **Preconditions:** Email does not already exist in `users`.
- **Steps:** Validate inputs -> hash password (`scrypt`) -> insert user -> create session hash -> log audit event -> return `201`.
- **Expected Outcome:** User is created and logged in with a 7-day Bearer token.
- **Files:** `src/modules/authentication/auth.routes.js`, `auth.service.js`, `auth.validation.js`, `src/utils/crypto.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as Signup Page
    participant API as Auth Service
    participant DB as MySQL

    User->>UI: Enter name email password
    UI->>API: POST /api/auth/register
    API->>API: Validate email and password rules
    alt Validation fails
        API-->>UI: 400 validation error
    else Valid input
        API->>DB: Check existing email in users
        alt Email already registered
            API-->>UI: 409 email exists
        else New user
            API->>API: Hash password with scrypt
            API->>DB: INSERT into users
            API->>DB: INSERT SHA-256 token hash into sessions
            API->>DB: INSERT auth.register in user_audit_logs
            API-->>UI: 201 token and user profile
        end
    end
```

### SD-02: User Login and Authentication Sequence
- **Requirement:** M1 Auth
- **Purpose:** Authenticate user credentials and issue a hashed session token.
- **Actors / Components:** User, `public/login.html`, `auth.service.js`, MySQL.
- **Preconditions:** Account exists (failure branch handles invalid credentials).
- **Steps:** Lowercase email -> fetch user -> verify `scrypt` hash -> insert session or log failure.
- **Expected Outcome:** Token stored in `sessionStorage` (`mirro_token`) and user redirected to `/dashboard`.
- **Files:** `src/modules/authentication/auth.service.js`, `public/login.html`, `public/js/core/api.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as Login Page
    participant API as Auth Service
    participant DB as MySQL

    User->>UI: Submit email and password
    UI->>API: POST /api/auth/login
    API->>DB: SELECT user by lowercased email
    API->>API: Verify scrypt hash
    alt Invalid email or password
        API->>DB: INSERT auth.login_failed in user_audit_logs
        API-->>UI: 401 Invalid credentials
    else Valid credentials
        API->>DB: INSERT token hash into sessions
        API->>DB: INSERT auth.login in user_audit_logs
        API-->>UI: 200 token and user profile
        UI->>UI: Save token in sessionStorage
    end
```

### SD-03: Workspace Creation Sequence
- **Requirement:** M1 Workspaces
- **Purpose:** Create a new workspace owned by the authenticated user.
- **Actors / Components:** User, `dashboard.js`, `workspace.routes.js`, `workspace.service.js`, MySQL.
- **Preconditions:** Valid Bearer session.
- **Steps:** Auth middleware validates token -> validate name -> insert `workspaces` and `workspace_members` (`owner`) -> return `201`.
- **Expected Outcome:** New workspace appears in the dashboard workspace bar.
- **Files:** `src/modules/workspaces/workspace.service.js`, `public/js/pages/dashboard.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as Dashboard UI
    participant MW as Auth Middleware
    participant Svc as Workspace Service
    participant DB as MySQL

    User->>UI: Click New workspace and submit name
    UI->>MW: POST /api/workspaces with Bearer token
    MW->>DB: Validate session token hash
    MW->>Svc: Forward req.user
    Svc->>Svc: Validate workspace name
    Svc->>DB: INSERT into workspaces
    Svc->>DB: INSERT owner row into workspace_members
    Svc->>DB: INSERT audit log
    Svc-->>UI: 201 workspace object
```

### SD-04: Board Creation Sequence
- **Requirement:** M1 Boards & Templates
- **Purpose:** Create a blank or template-seeded board.
- **Actors / Components:** User, `dashboard.js`, `board.service.js`, `template.model.js`, MySQL.
- **Preconditions:** Authenticated user; optional valid `templateId` or owned `workspaceId`.
- **Steps:** Validate payload -> insert `boards` and `board_members` (`owner`) -> optionally clone starter objects from `templates.objects_json` into `board_objects`.
- **Expected Outcome:** New board returned and ready to open at `/board/:boardId`.
- **Files:** `src/modules/boards/board.service.js`, `src/modules/templates/template.model.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as Dashboard UI
    participant Svc as Board Service
    participant DB as MySQL

    User->>UI: Create board or pick template
    UI->>Svc: POST /api/boards with name workspaceId templateId
    Svc->>DB: INSERT into boards
    Svc->>DB: INSERT owner row into board_members
    opt templateId provided
        Svc->>DB: SELECT objects_json from templates
        Svc->>DB: Bulk INSERT starter rows into board_objects
    end
    Svc->>DB: INSERT activity_logs and user_audit_logs
    Svc-->>UI: 201 created board
```

### SD-05: Role-Based Authorization Sequence
- **Requirement:** M1 RBAC
- **Purpose:** Enforce server-side board roles on every protected API endpoint.
- **Actors / Components:** Client, `auth.middleware.js`, MySQL (`sessions`, `boards`, `board_members`), Target Controller.
- **Preconditions:** Request targets a board-scoped route with `minRole`.
- **Steps:** Verify session -> load board -> resolve effective role (`owner` if `owner_id` matches, else `board_members.role`) -> compare `ROLE_RANK`.
- **Expected Outcome:** Allowed requests continue with `req.boardRole`; unauthorized requests fail with `401`, `403`, or `404`.
- **Files:** `src/middleware/auth.middleware.js`, `src/constants/board.constants.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    participant Client
    participant MW as requireBoardAccess
    participant DB as MySQL
    participant Ctrl as Route Controller

    Client->>MW: Request with Bearer token
    MW->>DB: SELECT session JOIN users
    alt Invalid session
        MW-->>Client: 401 Unauthorized
    else Valid session
        MW->>DB: SELECT board and board_members role
        alt Board missing
            MW-->>Client: 404 Board not found
        else Role rank below minRole
            MW-->>Client: 403 Forbidden
        else Authorized
            MW->>Ctrl: next with req.user and req.boardRole
            Ctrl-->>Client: 200 or 201 response
        end
    end
```

### SD-06: Share-Link Access Sequence
- **Requirement:** M1 Sharing
- **Purpose:** Create, preview, and redeem an expiring invite link.
- **Actors / Components:** Owner, Invitee, `share.html`, `share.service.js`, MySQL (`share_links`, `board_members`, `notifications`).
- **Preconditions:** Owner creates link (`editor`/`commenter`/`viewer` only); invitee authenticates to join.
- **Steps:** Owner creates link -> invitee previews unauthenticated -> invitee posts `/join` -> server checks expiry -> upserts `board_members`.
- **Expected Outcome:** Invitee gains the link's role (cannot escalate to `owner`).
- **Files:** `src/modules/sharing/share.service.js`, `public/share.html`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Owner
    actor Invitee
    participant API as Share Service
    participant DB as MySQL

    Owner->>API: POST /api/boards/:boardId/share-links
    API->>DB: INSERT expiring token into share_links
    API-->>Owner: 201 shareLink token
    Invitee->>API: GET /api/share/:token
    API->>DB: Lookup token and board metadata
    API-->>Invitee: 200 board name and role preview
    Invitee->>API: POST /api/share/:token/join with Bearer token
    alt Link missing or expired
        API-->>Invitee: 404 or 410 Link unavailable
    else Valid link
        API->>DB: Upsert member role in board_members
        API->>DB: INSERT activity log
        API-->>Invitee: 200 joined boardId and role
    end
```

---

## M2 — Infinite Canvas

### SD-07: Canvas Initialization Sequence
- **Requirement:** M2 Canvas
- **Purpose:** Load board page, fetch initial metadata/comments/AI jobs, connect WebSocket, and paint the HiDPI canvas.
- **Actors / Components:** User, `board.html`, `init.js`, `realtime-sync.js`, `renderer.js`, API, WebSocket Gateway.
- **Preconditions:** Valid `mirro_token` in `sessionStorage`.
- **Steps:** Parallel board API checks -> open `/ws/boards/:boardId` -> receive `yjs:sync` -> populate local `Y.Doc` -> resize canvas for `devicePixelRatio` -> render loop starts.
- **Expected Outcome:** Canvas renders all objects crisply with role-appropriate tools enabled.
- **Files:** `public/js/board/init.js`, `public/js/board/realtime-sync.js`, `public/js/board/renderer.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant Init as Board Init
    participant RT as Client Yjs Sync
    participant API as Express API
    participant WS as WS Gateway
    participant Render as Canvas Renderer

    User->>Init: Navigate to /board/:boardId
    par Fetch board data
        Init->>API: GET /api/boards/:boardId/objects
        Init->>API: GET /api/boards/:boardId/comments
    and Open realtime socket
        Init->>RT: Connect /ws/boards/:boardId
        RT->>WS: Upgrade with token
        WS-->>RT: ws connected and yjs sync
    end
    RT->>Init: Emit synced objects snapshot
    Init->>Render: Size canvas for DPR and draw frame
    Render-->>User: Interactive infinite canvas ready
```

### SD-08: Sticky Note Creation Sequence
- **Requirement:** M2 Canvas
- **Purpose:** Create a sticky note on the canvas and synchronize it via CRDT.
- **Actors / Components:** User, `interactions.js`, `realtime-sync.js`, `renderer.js`, WS Gateway, Room Manager, MySQL.
- **Preconditions:** User has `editor` or `owner` role.
- **Steps:** User selects Sticky tool (`S`) and clicks canvas -> local `Y.Doc` inserts new `Y.Map` -> canvas renders immediately -> delta sent over WS -> server validates & persists -> peers update.
- **Expected Outcome:** Sticky note appears instantly locally, persists to MySQL, and syncs live to collaborators.
- **Files:** `public/js/board/interactions.js`, `public/js/board/realtime-sync.js`, `src/modules/realtime/realtime.rooms.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant Int as Interactions
    participant RT as Client Yjs
    participant WS as WS Gateway
    participant Room as Yjs Room
    participant DB as MySQL

    User->>Int: Press S and click canvas
    Int->>RT: Insert sticky Y.Map with local origin
    RT->>Int: Trigger instant local canvas redraw
    RT->>WS: yjs update delta with clientSeq
    WS->>Room: Check editor role and sanitize object
    Room-->>WS: yjs ack and broadcast delta
    Room->>DB: Debounced flush to board_updates and board_objects
```

### SD-09: Canvas Object Editing and Movement Sequence
- **Requirement:** M2 Canvas
- **Purpose:** Move, resize, style, or edit text on an existing object.
- **Actors / Components:** User, `interactions.js`, `editor.js`, `realtime-sync.js`, WS Gateway, Room Manager.
- **Preconditions:** Editor role; object selected on canvas.
- **Steps:** During drag/resize send throttled `presence:transform` preview -> on pointer release or text commit write field-level changes to `Y.Map` -> broadcast `yjs:update` -> persist.
- **Expected Outcome:** Smooth local manipulation, live ghost preview for peers, exact final coordinates persisted.
- **Files:** `public/js/board/interactions.js`, `public/js/board/editor.js`, `src/modules/realtime/realtime.presence.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as Interactions and Editor
    participant RT as Client Yjs
    participant WS as WS Gateway
    participant Peers as Other Browsers

    loop While dragging or resizing
        User->>UI: Pointer move
        UI->>WS: presence transform preview
        WS-->>Peers: Show live movement preview
    end
    User->>UI: Release pointer or finish text edit
    UI->>RT: Update only changed fields in Y.Map
    RT->>WS: yjs update delta
    WS-->>RT: yjs ack
    WS-->>Peers: yjs update final state
```

### SD-10: Object Deletion Sequence
- **Requirement:** M2 Canvas
- **Purpose:** Delete selected object(s) from the canvas and MySQL.
- **Actors / Components:** User, `interactions.js`, `realtime-sync.js`, WS Gateway, Room Manager, MySQL.
- **Preconditions:** Editor role; one or more objects selected.
- **Steps:** User presses `Del` or clicks Delete -> removes keys from local `Y.Map('objects')` -> sends `yjs:update` -> server removes from `Y.Doc` and `board_objects` (`board_comments.object_id` becomes `NULL` via FK `ON DELETE SET NULL`).
- **Expected Outcome:** Objects disappear for all users while keeping comment threads intact.
- **Files:** `public/js/board/interactions.js`, `src/modules/realtime/realtime.sync.js`, `sql/schema.sql`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as Canvas UI
    participant RT as Client Yjs
    participant Room as Server Yjs Room
    participant DB as MySQL

    User->>UI: Press Delete key
    UI->>RT: Delete object key from Y.Map objects
    RT->>Room: Send yjs update via WebSocket
    Room->>Room: Apply delete and broadcast to peers
    Room->>DB: DELETE from board_objects on flush
    Note over DB: Linked board_comments keep history with object_id set NULL
```

### SD-11: Undo and Redo Sequence
- **Requirement:** M2 Canvas & M6 AI Integration
- **Purpose:** Undo/redo local user edits via `Y.UndoManager` or revert a shared AI edit if it is more recent.
- **Actors / Components:** User, `public/js/core/undo.js`, `realtime-sync.js`, `ai-facilitator.js`, `ai.service.js`.
- **Preconditions:** Undo stack non-empty or undoable AI job exists.
- **Steps:** Check whether latest un-undone change is an AI job newer than `lastLocalEditAt` -> if AI, call `/ai/jobs/:jobId/undo` -> else run `undoManager.undo()` -> send resulting Yjs delta to server.
- **Expected Outcome:** User edits revert safely without disturbing peers; AI edits revert globally for everyone.
- **Files:** `public/js/core/undo.js`, `public/js/board/realtime-sync.js`, `public/js/components/ai-facilitator.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant Undo as Undo Controller
    participant AI as AI Facilitator
    participant RT as Client Yjs UndoManager
    participant Server as Express and WS Server

    User->>Undo: Press Ctrl+Z or click Undo
    alt Latest change is an undoable AI job
        Undo->>AI: tryUndoLatestAi
        AI->>Server: POST /api/boards/:boardId/ai/jobs/:jobId/undo
        Server-->>AI: 200 job undone and broadcast yjs update
    else Latest change is local canvas edit
        Undo->>RT: undoManager.undo
        RT->>Server: Send inverse yjs update delta
        Server-->>RT: yjs ack and broadcast to peers
    end
```

---

## M3 — Realtime Collaboration

### SD-12: Two-User Realtime Collaboration Sequence
- **Requirement:** M3 Realtime Sync
- **Purpose:** Synchronize edits between two browsers connected to the same board.
- **Actors / Components:** User A, User B, WS Gateway, Server Yjs Room.
- **Preconditions:** Both users joined `/ws/boards/:boardId`.
- **Steps:** A edits -> delta sent to server -> server validates, applies to `Y.Doc`, sends `yjs:ack` to A and `yjs:update` to B.
- **Expected Outcome:** B sees A's change live with no refresh.
- **Files:** `src/modules/realtime/realtime.gateway.js`, `src/modules/realtime/realtime.rooms.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor A as User A
    actor B as User B
    participant GW as WS Gateway
    participant Room as Yjs Room

    A->>GW: yjs update delta
    GW->>Room: Apply sanitized delta to Y.Doc
    Room-->>GW: Delta accepted
    GW-->>A: yjs ack clientSeq
    GW-->>B: yjs update delta
    B->>B: Apply delta and redraw canvas
```

### SD-13: Six-User Concurrent Editing Sequence
- **Requirement:** M3 Evaluation Test (6 simultaneous browsers)
- **Purpose:** Guarantee zero lost edits when six editors modify a board concurrently.
- **Actors / Components:** Browsers 1 to 6, WS Gateway, Server Yjs Room, MySQL.
- **Preconditions:** All 6 browsers authenticated as `editor`+ on the same board.
- **Steps:** All clients emit updates concurrently -> server serializes application onto the room `Y.Doc` -> Yjs merges all updates deterministically -> broadcasts deltas to peer sockets -> single-flight `flushRoom` persists merged state.
- **Expected Outcome:** All 6 browsers and MySQL converge to the exact same object set with zero lost edits.
- **Files:** `src/modules/realtime/realtime.rooms.js`, `src/modules/realtime/realtime.gateway.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    participant B13 as Browsers 1 to 3
    participant B46 as Browsers 4 to 6
    participant GW as WS Gateway
    participant Room as Yjs Room
    participant DB as MySQL

    par Concurrent edits from all 6 browsers
        B13->>GW: Stream yjs update deltas
    and
        B46->>GW: Stream yjs update deltas
    end
    loop For each received delta
        GW->>Room: Apply delta inside Y.Doc transaction
        GW-->>B13: Broadcast peer deltas and acks
        GW-->>B46: Broadcast peer deltas and acks
    end
    Room->>DB: Single-flight flush writes merged state
```

### SD-14: CRDT Conflict Resolution Sequence
- **Requirement:** M3 CRDT
- **Purpose:** Merge concurrent edits to the same object without losing changes.
- **Actors / Components:** User A (moves sticky), User B (edits text), Server Yjs Room.
- **Preconditions:** Both start from the same sticky note state.
- **Steps:** A updates `x, y` while B updates `text` -> Yjs merges separate keys inside the nested `Y.Map` -> both replicas contain new `(x, y)` AND new `text`.
- **Expected Outcome:** Neither edit overwrites the other; same-field races converge deterministically via Yjs Lamport clocks.
- **Files:** `src/modules/realtime/realtime.sync.js`, `public/js/board/realtime-sync.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor A as User A
    actor B as User B
    participant Room as Server Yjs Room

    A->>Room: Update obj_1 x=300 y=200
    B->>Room: Update obj_1 text New copy
    Room->>Room: Merge distinct nested Y.Map keys
    Room-->>A: Broadcast text New copy
    Room-->>B: Broadcast x=300 y=200
    Note over A,B: Both converge to x=300 y=200 and text New copy
```

### SD-15: Offline Editing and Reconnection Sequence
- **Requirement:** M3 & M4 Offline Resilience
- **Purpose:** Preserve edits made offline across disconnects or page reloads and merge cleanly after reconnect.
- **Actors / Components:** User, `public/js/board/realtime-sync.js`, `localStorage`, WS Gateway.
- **Preconditions:** Socket disconnects or network drops.
- **Steps:** Record dirty object fields/deletes/meta in `localStorage` -> on reconnect wait for fresh `yjs:sync` -> replay patches onto synced `Y.Doc` -> transmit deltas -> clear `localStorage` on `yjs:ack`.
- **Expected Outcome:** Zero lost offline edits and zero orphaned CRDT `pendingStructs`.
- **Files:** `public/js/board/realtime-sync.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant RT as Client Yjs Sync
    participant LS as localStorage
    participant WS as WS Gateway

    User->>RT: Edit object while offline
    RT->>RT: Update local canvas immediately
    RT->>LS: Persist mirro_offline_patches
    Note over RT,WS: Network restored
    RT->>WS: Reconnect WebSocket
    WS-->>RT: Fresh yjs sync server state
    RT->>RT: Replay saved patches onto synced Y.Doc
    RT->>WS: Send merged yjs update delta
    WS-->>RT: yjs ack
    RT->>LS: Clear persisted offline patches
```

### SD-16: Live Cursor Synchronization Sequence
- **Requirement:** M3 Presence
- **Purpose:** Broadcast collaborator cursor coordinates smoothly without touching MySQL or CRDT state.
- **Actors / Components:** User A, `presence.js`, WS Gateway, `realtime.presence.js`, User B.
- **Preconditions:** Both connected to the board socket.
- **Steps:** A sends throttled `presence:cursor` `{ x, y }` -> server validates & updates in-memory presence map -> relays to peers (never persisted).
- **Expected Outcome:** User B sees User A's labeled colored cursor moving in real time.
- **Files:** `public/js/board/presence.js`, `src/modules/realtime/realtime.presence.js`, `src/modules/realtime/realtime.gateway.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor A as User A
    participant GW as WS Gateway
    participant Pres as Presence Map
    actor B as User B

    A->>GW: presence cursor x and y
    GW->>Pres: Update in-memory cursor for User A
    GW-->>B: Relay presence cursor to room peers
    B->>B: Paint User A cursor overlay on canvas
```

### SD-17: User Presence and Disconnection Sequence
- **Requirement:** M3 Presence
- **Purpose:** Track active collaborators joining and leaving the board room.
- **Actors / Components:** User A, User B, WS Gateway, Presence Map.
- **Preconditions:** Board WebSocket room active.
- **Steps:** On join send full `presence:state` to new client and `presence:join` to peers -> on socket close remove connection and broadcast `presence:leave`.
- **Expected Outcome:** Topbar avatar stack and cursor overlays stay accurate.
- **Files:** `src/modules/realtime/realtime.gateway.js`, `src/modules/realtime/realtime.presence.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor A as User A
    actor B as User B
    participant GW as WS Gateway
    participant Pres as Presence Map

    A->>GW: Open board WebSocket
    GW->>Pres: Register User A connection
    GW-->>A: presence state list of active users
    GW-->>B: presence join User A
    A->>GW: Close tab or disconnect
    GW->>Pres: Remove User A connection
    GW-->>B: presence leave User A
```

### SD-18: WebSocket Reconnection Sequence
- **Requirement:** M3 Reliability
- **Purpose:** Automatically re-establish dropped board sockets and resync state.
- **Actors / Components:** Browser `realtime-sync.js`, WS Gateway, Room Manager.
- **Preconditions:** Unexpected WebSocket close event.
- **Steps:** Transition UI badge to reconnecting -> exponential backoff timer -> reopen WS -> authenticate -> receive fresh `yjs:sync` -> replay offline queue if any.
- **Expected Outcome:** Transparent recovery with status badge returning to synced.
- **Files:** `public/js/board/realtime-sync.js`, `src/modules/realtime/realtime.gateway.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    participant RT as Client Yjs Sync
    participant WS as WS Gateway
    participant Room as Yjs Room

    WS--xRT: Socket closed unexpectedly
    RT->>RT: Show reconnecting status and wait backoff
    loop Until connected
        RT->>WS: Attempt reconnect to /ws/boards/:boardId
    end
    WS->>Room: Ensure board room loaded
    WS-->>RT: ws connected and fresh yjs sync
    RT->>RT: Replay queued offline edits and clear badge
```

---

## M4 — Persistence and Version History

### SD-19: Incremental CRDT Update Persistence Sequence
- **Requirement:** M4 Persistence
- **Purpose:** Persist debounced binary Yjs deltas to `board_updates` and mirror normalized rows in `board_objects`.
- **Actors / Components:** Room Manager (`realtime.rooms.js`), Sync Engine (`realtime.sync.js`), MySQL.
- **Preconditions:** Active room has pending dirty updates.
- **Steps:** Debounce timer triggers single-flight `flushRoom` -> append binary delta to `board_updates` -> upsert/delete dirty `board_objects` -> write grouped `activity_logs`.
- **Expected Outcome:** Edits durably stored in MySQL without blocking interactive WS traffic.
- **Files:** `src/modules/realtime/realtime.rooms.js`, `src/modules/realtime/realtime.sync.js`, `src/modules/history/history.model.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    participant Room as Yjs Room Manager
    participant Sync as realtime.sync.js
    participant DB as MySQL

    Room->>Room: Debounce fires and acquires flushPromise lock
    Room->>DB: INSERT binary delta into board_updates
    Room->>Sync: flushDirtyRoomToDb
    Sync->>DB: Upsert or DELETE dirty rows in board_objects
    Room->>DB: INSERT grouped events into activity_logs
    Room->>Room: Release flushPromise lock and drain remaining dirty queue
```

### SD-20: Snapshot Creation Sequence
- **Requirement:** M4 Snapshots
- **Purpose:** Save a manual or automatic version history snapshot into `board_versions`.
- **Actors / Components:** Editor/Owner, `history.js`, `history.service.js`, `history.model.js`, Room Manager, MySQL.
- **Preconditions:** `editor`+ role.
- **Steps:** Flush active room -> encode full `Y.Doc` state -> gzip-compress blob -> insert `board_versions` row -> prune old versions beyond retention limit.
- **Expected Outcome:** New version entry visible in Version history drawer.
- **Files:** `src/modules/history/history.service.js`, `src/modules/history/history.model.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Editor
    participant UI as History Drawer
    participant Svc as History Service
    participant Room as Room Manager
    participant DB as MySQL

    Editor->>UI: Click Save version with label
    UI->>Svc: POST /api/boards/:boardId/versions
    Svc->>Room: flushRoom before snapshotting
    Svc->>Svc: Encode Yjs Doc and gzip compress blob
    Svc->>DB: INSERT row into board_versions
    Svc->>DB: Prune old versions if over retention cap
    Svc-->>UI: 201 saved version metadata
```

### SD-21: Snapshot Compaction Sequence
- **Requirement:** M4 Compaction
- **Purpose:** Roll up accumulated `board_updates` rows into one baseline `board_snapshots` row.
- **Actors / Components:** Room Manager or Owner (`POST /compact`), `history.model.js`, MySQL.
- **Preconditions:** Threshold reached (`40` updates or `512 KB`) or manual Owner trigger.
- **Steps:** Encode full `Y.Doc` state -> upsert `board_snapshots` with current `seq_num` -> delete superseded `board_updates` rows -> reset counters.
- **Expected Outcome:** Cold load stays fast regardless of edit history length.
- **Files:** `src/modules/realtime/realtime.rooms.js`, `src/modules/history/history.model.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    participant Trigger as Threshold or Owner
    participant Room as Yjs Room
    participant DB as MySQL

    Trigger->>Room: Compact board snapshot
    Room->>Room: Encode full Yjs Doc state
    Room->>DB: UPSERT board_snapshots with seq_num
    Room->>DB: DELETE board_updates up to snapshot seq_num
    Room->>Room: Reset updatesSinceCompact and update cachedSyncState
```

### SD-22: Board Loading and Recovery Sequence
- **Requirement:** M4 Recovery & 2K Performance
- **Purpose:** Rebuild a board's `Y.Doc` cleanly after idle eviction or full server restart.
- **Actors / Components:** User, WS Gateway, Room Manager, `realtime.sync.js`, MySQL.
- **Preconditions:** No in-memory room currently loaded for `boardId`.
- **Steps:** Single `LEFT JOIN` query checks `board_snapshots` and `EXISTS(board_updates)` -> if snapshot exists apply snapshot + tail updates (or reuse `cachedSyncState` directly) -> else seed from `board_objects`.
- **Expected Outcome:** Full board recovered accurately in `< 2s` even at 2,000 objects (`1,071.5 ms` measured).
- **Files:** `src/modules/realtime/realtime.sync.js`, `src/modules/realtime/realtime.rooms.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant WS as WS Gateway
    participant Room as Room Manager
    participant DB as MySQL

    User->>WS: Connect /ws/boards/:boardId
    WS->>Room: getOrCreateRoom
    Room->>DB: LEFT JOIN board_snapshots with EXISTS board_updates
    alt Snapshot exists
        opt Tail updates exist
            Room->>DB: SELECT tail board_updates ordered by seq_num
            Room->>Room: Apply snapshot and tail updates
        end
    else No snapshot yet
        Room->>DB: SELECT board_objects and boards metadata
        Room->>Room: Seed Yjs Doc from rows
    end
    Room-->>WS: Room ready with cachedSyncState
    WS-->>User: Send yjs sync base64 state
```

### SD-23: Version History Retrieval Sequence
- **Requirement:** M4 History
- **Purpose:** Fetch version history metadata list quickly without transferring binary blobs.
- **Actors / Components:** User (`viewer`+), `history.js`, `history.controller.js`, `history.model.js`, MySQL.
- **Preconditions:** Valid Bearer token with `viewer`+ role.
- **Steps:** Query `board_versions` excluding `state_blob` -> return ordered list with labels, sources, object counts, sizes, and timestamps.
- **Expected Outcome:** Fast drawer open with restore buttons shown only for `editor`+.
- **Files:** `src/modules/history/history.model.js`, `public/js/components/history.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as History Drawer
    participant API as History API
    participant DB as MySQL

    User->>UI: Open Version history
    UI->>API: GET /api/boards/:boardId/versions
    API->>DB: SELECT metadata columns excluding state_blob
    DB-->>API: Ordered version rows
    API-->>UI: 200 versions metadata list
```

### SD-24: Restore Previous Board Version Sequence
- **Requirement:** M4 Restore
- **Purpose:** Restore a selected historical snapshot safely while syncing all connected browsers.
- **Actors / Components:** Editor/Owner, `history.service.js`, Room Manager, MySQL.
- **Preconditions:** `editor`+ role; valid `versionId` on `boardId`.
- **Steps:** Flush pending room edits -> save current state as safety backup -> load & gunzip target blob -> replace `board_objects` & `board_snapshots` inside MySQL -> call `replaceRoomState` -> broadcast new state to every connected browser.
- **Expected Outcome:** Board reverts cleanly for all users and remains recoverable via the safety backup.
- **Files:** `src/modules/history/history.service.js`, `src/modules/realtime/realtime.rooms.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Editor
    participant API as History Service
    participant Room as Room Manager
    participant DB as MySQL
    participant Peers as All Browsers

    Editor->>API: POST /api/boards/:boardId/versions/:versionId/restore
    API->>Room: flushRoom pending edits
    API->>DB: Save current board as safety restore backup
    API->>DB: Load and gunzip target version state_blob
    API->>DB: Replace board_objects and board_snapshots in transaction
    API->>Room: replaceRoomState with restored Yjs Doc
    Room-->>Peers: Broadcast fresh synced board state
    API-->>Editor: 200 restore succeeded
```

---

## M5 — Comments and Notifications

### SD-25: Comment Creation Sequence
- **Requirement:** M5 Comments
- **Purpose:** Anchor a new comment thread to an object or canvas coordinate and sync live.
- **Actors / Components:** Commenter+, `comments.js`, `comment.service.js`, `comment.model.js`, MySQL, WS Gateway.
- **Preconditions:** `commenter`+ role.
- **Steps:** Validate body & anchor -> check optional `objectId` exists -> insert `board_comments` (`parent_id = NULL`) -> broadcast `comment:created` -> notify any `@mentioned` members.
- **Expected Outcome:** Pin and thread appear immediately for all viewers.
- **Files:** `src/modules/comments/comment.service.js`, `public/js/components/comments.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User as Commenter
    participant UI as Comments Drawer
    participant Svc as Comment Service
    participant DB as MySQL
    participant WS as WS Gateway

    User->>UI: Enter comment and click Post
    UI->>Svc: POST /api/boards/:boardId/comments
    Svc->>DB: Validate role and optional objectId
    Svc->>DB: INSERT root row into board_comments
    Svc->>WS: Broadcast comment created to board room
    Svc-->>UI: 201 created comment
```

### SD-26: Comment Reply Sequence
- **Requirement:** M5 Threads
- **Purpose:** Post a nested reply under an existing root thread and notify thread participants.
- **Actors / Components:** Commenter+, `comment.service.js`, `notification.service.js`, MySQL, WS Gateway.
- **Preconditions:** Valid `parentId` on the same board.
- **Steps:** Insert reply row with `parent_id = root.id` -> broadcast `comment:created` -> query distinct thread participants -> insert private reply notifications (excluding self) -> push live over `/ws/notifications`.
- **Expected Outcome:** Reply nests under root thread and notifies participants live.
- **Files:** `src/modules/comments/comment.service.js`, `src/modules/comments/comment.model.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User as Commenter
    participant Svc as Comment Service
    participant DB as MySQL
    participant Notif as Notification Service
    participant WS as WS Gateway

    User->>Svc: POST /api/boards/:boardId/comments with parentId
    Svc->>DB: Verify parent thread exists on board
    Svc->>DB: INSERT reply row into board_comments
    Svc->>WS: Broadcast comment created to board room
    Svc->>DB: SELECT distinct thread participants
    Svc->>Notif: Create reply notifications excluding author
    Notif->>WS: Push notification new to recipients
    Svc-->>User: 201 created reply
```

### SD-27: User Mention Sequence
- **Requirement:** M5 `@mentions`
- **Purpose:** Parse `@Handle` mentions against active board members and notify them privately.
- **Actors / Components:** Commenter+, `comments.js`, `comment.validation.js`, `comment.service.js`, MySQL, WS Gateway.
- **Preconditions:** Mentioned user is a member of the board.
- **Steps:** UI suggests handles on `@` -> server extracts handles & matches against `board_members` -> stores resolved user IDs in `mentions_json` -> creates `notifications` row per mentioned member -> emits `notification:new`.
- **Expected Outcome:** Mentioned user receives a live bell badge and pending-mention badge on the thread until replying.
- **Files:** `src/modules/comments/comment.service.js`, `public/js/components/comments.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Author
    participant UI as Comments Drawer
    participant Svc as Comment Service
    participant DB as MySQL
    participant WS as WS Gateway
    actor Mentioned as Mentioned Member

    Author->>UI: Type @ and pick member handle
    UI->>Svc: POST comment with mention text
    Svc->>DB: Lookup active board_members
    Svc->>Svc: Resolve valid handles and store mentions_json
    Svc->>DB: INSERT board_comments and notifications rows
    Svc->>WS: Push notification new to user socket
    WS-->>Mentioned: Update unread bell badge live
```

### SD-28: Notification Generation and Retrieval Sequence
- **Requirement:** M5 Notifications
- **Purpose:** Fetch private unread/read notifications and mark them as read.
- **Actors / Components:** User, `notifications.js`, `notification.routes.js`, `notification.service.js`, MySQL.
- **Preconditions:** Authenticated user.
- **Steps:** Opening bell fetches `GET /api/notifications` -> clicking item calls `POST .../read` -> clicking Mark all calls `POST .../read-all` -> badge clears.
- **Expected Outcome:** Notifications remain strictly private per `user_id`.
- **Files:** `src/modules/notifications/notification.service.js`, `public/js/components/notifications.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor User
    participant UI as Notification Bell
    participant API as Notification API
    participant DB as MySQL

    User->>UI: Click bell icon
    UI->>API: GET /api/notifications with Bearer token
    API->>DB: SELECT notifications for req.user.id
    API-->>UI: 200 items and unreadCount
    User->>UI: Click notification item
    UI->>API: POST /api/notifications/:id/read
    API->>DB: UPDATE is_read = 1 scoped to user_id
    API-->>UI: 200 updated status
```

---

## Evaluation API & Shared CRDT Integration

### SD-29: Evaluation Session Creation Sequence
- **Requirement:** Automated Evaluation Hook
- **Purpose:** Provision an isolated board and 4 role-scoped tokens for automated grading when `ENABLE_EVAL_HOOKS=true`.
- **Actors / Components:** Grader, `eval.routes.js`, `eval.service.js`, `env.js`, MySQL.
- **Preconditions:** `ENABLE_EVAL_HOOKS=true` (returns `403` when false).
- **Steps:** Check env flag -> begin MySQL transaction -> create 4 users (`owner`, `editor`, `commenter`, `viewer`), 4 hashed sessions, 1 board, and 4 `board_members` rows -> commit -> return snake_case tokens.
- **Expected Outcome:** Returns `201` with `{ board_id, owner_token, editor_token, commenter_token, viewer_token }`.
- **Files:** `src/modules/eval/eval.routes.js`, `src/modules/eval/eval.service.js`, `src/config/env.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Grader
    participant Eval as Eval Service
    participant DB as MySQL

    Grader->>Eval: POST /api/eval/session
    alt ENABLE_EVAL_HOOKS is not true
        Eval-->>Grader: 403 Eval hooks are disabled
    else Flag enabled
        Eval->>DB: BEGIN transaction
        Eval->>DB: INSERT 4 eval users and 4 hashed sessions
        Eval->>DB: INSERT board and 4 board_members roles
        Eval->>DB: COMMIT
        Eval-->>Grader: 201 board_id and 4 role tokens
    end
```

### SD-30: Evaluation API Object Creation Sequence
- **Requirement:** Evaluation Object Contract
- **Purpose:** Create a board object via REST API and inject it into the same live CRDT document used by browsers.
- **Actors / Components:** Grader/Client, `auth.middleware.js`, `object.service.js`, Room Manager, MySQL, Connected Browsers.
- **Preconditions:** Valid `editor`+ Bearer token.
- **Steps:** Authorize -> validate style/dimensions -> insert into MySQL `board_objects` -> call `applyRestMutation` on active Yjs room -> broadcast `yjs:update` -> return `201 { id, object }`.
- **Expected Outcome:** Object exists in both MySQL and live connected browsers immediately.
- **Files:** `src/modules/objects/object.routes.js`, `src/modules/objects/object.service.js`, `src/modules/realtime/realtime.rooms.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Grader
    participant API as Object Service
    participant DB as MySQL
    participant Room as Yjs Room
    participant Browser as Connected Browser

    Grader->>API: POST /api/boards/:boardId/objects with Bearer token
    API->>DB: Verify editor role and INSERT into board_objects
    API->>Room: applyRestMutation upsertObjects origin rest-sync
    Room-->>Browser: Broadcast yjs update delta over WebSocket
    Browser->>Browser: Redraw canvas with new object
    API-->>Grader: 201 id and object
```

### SD-31: Evaluation API Object Update and Browser Synchronization Sequence
- **Requirement:** Evaluation Object Contract
- **Purpose:** Update an object via `PATCH` REST API and synchronize the updated fields live into connected browsers via CRDT.
- **Actors / Components:** Grader/Client, `object.service.js`, Room Manager, MySQL, Connected Browsers.
- **Preconditions:** Valid `editor`+ Bearer token; object exists on board.
- **Steps:** Authorize -> load current row -> validate partial patch -> update `board_objects` -> call `applyRestMutation` with `nextObj` -> broadcast `yjs:update` -> return `200 { ok: true, object }`.
- **Expected Outcome:** Connected browser updates live without refreshing; subsequent `GET /objects` reflects exact same state.
- **Files:** `src/modules/objects/object.service.js`, `src/modules/realtime/realtime.rooms.js`
- **Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Grader
    participant API as Object Service
    participant DB as MySQL
    participant Room as Yjs Room
    participant Browser as Connected Browser

    Grader->>API: PATCH /api/boards/:boardId/objects/:id
    API->>DB: Verify editor role and load object
    API->>DB: UPDATE changed fields in board_objects
    API->>Room: applyRestMutation upsertObjects origin rest-sync
    Room-->>Browser: Broadcast yjs update delta
    Browser->>Browser: Merge updated fields and redraw
    API-->>Grader: 200 ok true and updated object
    Grader->>API: GET /api/boards/:boardId/objects
    API-->>Grader: 200 objects array matching live canvas
```

### REST Evaluation API & Browser Shared-CRDT Overview

**Purpose:** Shows how automated REST requests and live browser WebSocket edits converge inside the exact same server `Y.Doc`.  
**Status:** IMPLEMENTED

```mermaid
sequenceDiagram
    actor Grader as Eval REST Client
    actor User as Live Browser
    participant API as Express Object API
    participant WS as WS Gateway
    participant Room as Shared Yjs Room
    participant DB as MySQL

    Grader->>API: POST or PATCH /api/boards/:boardId/objects
    API->>DB: Write validated row to board_objects
    API->>Room: applyRestMutation origin rest-sync
    Room-->>WS: Emit yjs update delta
    WS-->>User: Deliver update live
    User->>WS: Edit object on canvas yjs update
    WS->>Room: Apply CRDT delta to same Y.Doc
    Room->>DB: Flush updates and board_objects
    Grader->>API: GET /api/boards/:boardId/objects
    API->>DB: Query board_objects
    API-->>Grader: Reflects both REST and browser edits
```

## Related Documentation
- [02-SYSTEM-ARCHITECTURE.md](./02-SYSTEM-ARCHITECTURE.md)
- [07-REALTIME-CRDT-DOCUMENTATION.md](./07-REALTIME-CRDT-DOCUMENTATION.md)
- [10-API-DOCUMENTATION.md](./10-API-DOCUMENTATION.md)
