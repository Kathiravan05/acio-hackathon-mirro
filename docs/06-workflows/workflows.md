# Mirro — UML Diagrams & Feature Workflows

All diagrams below reflect the actual implemented architecture, modules, database tables, and HTTP routes in `acio-hackathon-mirro`.

---

## 1. Use Case Diagram

```mermaid
flowchart LR
  Guest(["Unauthenticated Visitor"])
  Member(["Authenticated User"])
  Editor(["Board Editor / Owner"])
  Owner(["Board / Workspace Owner"])
  Grader(["Automated Eval Runner"])

  subgraph MirroSystem["Mirro Application Boundaries"]
    UC1["Sign Up / Log In / Log Out"]
    UC2["Preview Invite Link (/share/:token)"]
    UC3["Manage Workspaces (Personal, Create, Rename, Delete)"]
    UC4["Create Board (Blank or MySQL Template) & Move Board"]
    UC5["View Canvas Objects & Shared Activity Logs"]
    UC6["Draw, Style, Rotate, Mirror & Reorder Layers (7 Types)"]
    UC7["Batch Mutate & Undo / Redo (50 Steps)"]
    UC8["Manage Collaborators & Expiring Share Links"]
    UC9["Inspect Private Account Audit Logs"]
    UC10["Provision 4-Role Eval Session (ENABLE_EVAL_HOOKS=true)"]
  end

  Guest --> UC1
  Guest --> UC2
  Member --> UC3
  Member --> UC4
  Member --> UC5
  Member --> UC9
  Editor --> UC6
  Editor --> UC7
  Owner --> UC8
  Grader --> UC10
```

---

## 2. Activity Diagrams

### 2.1 User Registration & Auto-Workspace Flow

```mermaid
flowchart TD
  Start(["POST /api/auth/register"]) --> Validate["validateSignupInput: trim name, lowercase email, check @ and min 6 password"]
  Validate --> ValidOK{"Input valid?"}
  ValidOK -->|No| R400["Return 400 Bad Request"]
  ValidOK -->|Yes| Exists{"userEmailExists?"}
  Exists -->|Yes| R409["Return 409 Conflict"]
  Exists -->|No| Hash["hashPassword: 16B salt + scrypt 64B"]
  Hash --> InsertUser["INSERT INTO users"]
  InsertUser --> MakeSession["makeToken -> SHA-256 hash -> INSERT INTO sessions 7d"]
  MakeSession --> EnsureWS["ensureDefaultWorkspace: create Personal if 0 workspaces"]
  EnsureWS --> Audit["logUserAudit auth.signup"]
  Audit --> R201["Return 201 token and user"]
```

### 2.2 Login & Safe Redirect Flow

```mermaid
flowchart TD
  Visit(["Open /login or protected page"]) --> HasToken{"Token in sessionStorage?"}
  HasToken -->|No| Submit["User submits email + password -> POST /api/auth/login"]
  Submit --> Lookup["findUserByEmailWithHash"]
  Lookup --> Verify{"User found and scrypt verified?"}
  Verify -->|No| FailLog["logUserAudit auth.login_failed -> 401 Invalid credentials"]
  Verify -->|Yes| Issue["Save SHA-256 session -> logUserAudit auth.login -> 200 token and user"]
  Issue --> SaveStore["apiSetToken in sessionStorage"]
  SaveStore --> NextCheck{"Valid relative next path (starts / not //)?"}
  NextCheck -->|Yes| GoNext["Redirect to next target (e.g. /share/token)"]
  NextCheck -->|No| GoDash["Redirect to /dashboard"]
  HasToken -->|Yes| GoDash
```

---

## 3. Sequence Diagrams

### 3.1 Canvas Object Creation & Rendering Flow

```mermaid
sequenceDiagram
  autonumber
  participant User as Collaborator
  participant Inter as board/interactions.js
  participant Sync as board/api-sync.js
  participant Express as object.routes + auth.middleware
  participant Svc as object.service.js
  participant DB as MySQL board_objects
  participant Render as board/renderer.js

  User->>Inter: Click or drag shape tool (S R O D T L F)
  Inter->>Sync: apiCreateBoardObject(boardId, payload)
  Sync->>Express: POST /api/boards/boardId/objects with Bearer token
  Express->>DB: requireAuth and requireBoardRole editor
  Express->>Svc: createBoardObject()
  Svc->>Svc: validateObjectStyleFields and clamp bounds
  Svc->>DB: SELECT MAX z_index and INSERT INTO board_objects
  Svc->>DB: UPDATE boards.updated_at and INSERT activity_logs
  Svc-->>Sync: 201 id and object
  Sync-->>Inter: Push local object and push Undo action
  Inter->>Render: requestDraw (viewport culling and z_index sort)
```

### 3.2 Share Link Creation & Collaborator Join Flow

```mermaid
sequenceDiagram
  autonumber
  participant Owner as Owner Tab
  participant API as sharing/share.routes.js
  participant Svc as sharing/share.service.js
  participant DB as MySQL share_links and board_members
  participant Guest as Teammate Tab

  Owner->>API: POST /api/boards/boardId/share-links role editor, 14d
  API->>Svc: createShareLink()
  Svc->>DB: INSERT INTO share_links (token, role, created_by, expires_at)
  Svc-->>Owner: 201 shareLink token, role, expiresAt

  Guest->>API: GET /api/share/token (public preview)
  API->>Svc: previewShareLink()
  Svc->>DB: SELECT board name, role, expires_at, creator name
  Svc-->>Guest: 200 boardName, role, expiresAt, sharedByName

  Guest->>API: POST /api/share/token/join with Bearer token
  API->>Svc: joinBoardViaShareLink()
  Svc->>DB: Check currentRole in board_members
  alt Existing role at least link role
    Svc-->>Guest: 200 boardId and currentRole (never downgrades)
  else New member or lower role
    Svc->>DB: INSERT/UPDATE board_members (sets invited_by) and activity_logs
    Svc-->>Guest: 200 boardId and link.role
  end
```

---

## 4. Module / Class Responsibility Diagram

```mermaid
classDiagram
  class AppExpress {
    +jsonParserMiddleware()
    +staticAssetsMiddleware()
    +htmlRoutes()
    +featureRouters()
    +errorMiddleware()
  }
  class AuthMiddleware {
    +requireAuth(req, res, next)
    +requireBoardRole(minRole)
  }
  class AuthService {
    +signupUser(body)
    +loginUser(body)
    +logoutUser(req)
    +getCurrentSessionProfile(user)
  }
  class BoardService {
    +createBoard(userId, payload)
    +updateBoard(userId, boardId, payload)
    +updateBoardBackground(userId, boardId, bgColor)
    +deleteBoard(userId, boardId)
  }
  class ObjectService {
    +getBoardObjects(boardId)
    +createBoardObject(boardId, userId, body)
    +updateBoardObject(boardId, objectId, userId, body)
    +batchMutateBoardObjects(boardId, userId, body)
    +deleteBoardObject(boardId, objectId, userId)
  }
  class ShareService {
    +getBoardAccess(boardId, boardRole)
    +inviteOrUpdateMember(boardId, actorId, body)
    +removeBoardMember(boardId, targetUserId, actorId)
    +createShareLink(boardId, actorId, body)
    +joinBoardViaShareLink(token, userId)
  }
  class BoardGeometryUtils {
    +getObjectBounds(obj)
    +getLayerTier(type)
    +computeLayerOrder(objects, selectedIds, action)
    +computeMirrorUpdates(objects, selectedIds, axis)
    +findHiddenObjectIds(objects)
  }

  AppExpress --> AuthMiddleware
  AppExpress --> AuthService
  AppExpress --> BoardService
  AppExpress --> ObjectService
  AppExpress --> ShareService
  ObjectService --> BoardGeometryUtils
```

---

## 5. Component & Frontend Canvas Interaction Diagram

```mermaid
flowchart LR
  Init["board/init.js"] --> State["board/state.js"]
  Init --> Sync["board/api-sync.js"]
  Interactions["board/interactions.js"] --> Hit["board/hit-testing.js"]
  Interactions --> Geom["board/geometry.js"]
  Interactions --> Editor["board/editor.js"]
  Interactions --> Layers["board/layers-stack.js"]
  Interactions --> Sync
  Editor --> Render["board/renderer.js"]
  Layers --> Render
  Sync --> Render
```

---

## 6. State Machine Diagrams

### 6.1 Board Access & Session Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Unauthenticated: Open board URL without token
  Unauthenticated --> LoginRedirect: Redirect to login with next param
  LoginRedirect --> Authenticated: Valid Bearer token stored
  Authenticated --> AccessDenied: GET access returns 403
  Authenticated --> ReadOnlyBoard: Role is viewer or commenter
  Authenticated --> EditableBoard: Role is editor or owner
  ReadOnlyBoard --> CanvasPanZoom: Editing tools and batch saves disabled
  EditableBoard --> CanvasEditing: 7 tools, styling, mirror, layers, Undo/Redo
  AccessDenied --> [*]: Click Back to Dashboard
```

### 6.2 Canvas Pointer Interaction State (`public/js/board/interactions.js`)

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Panning: Hand tool H or Space plus drag
  Idle --> CreatingObject: Shape tool S R O D T L F drag
  Idle --> MarqueeSelecting: Select tool drag on empty canvas
  Idle --> MovingSelection: Drag selected objects
  Idle --> ResizingObject: Drag bottom-right corner handle
  Idle --> ReaimingConnector: Drag connector start or end handle
  Idle --> RotatingObject: Drag top rotation handle with Shift 15deg snap
  Idle --> InlineTextEdit: Double-click object or new frame prompt

  CreatingObject --> Idle: POST object and push Undo
  MovingSelection --> Idle: POST batch and push Undo
  ResizingObject --> Idle: PATCH object and push Undo
  ReaimingConnector --> Idle: PATCH object and push Undo
  RotatingObject --> Idle: PATCH object and push Undo
  InlineTextEdit --> Idle: Blur or Enter saves text
  MarqueeSelecting --> Idle: Update selectedIds
  Panning --> Idle: Pointer up
```

---

## 7. Feature-Wise Workflows & User Journeys

### 7.1 Workspace & Template Board Creation Journey

```mermaid
flowchart TD
  Dash(["/dashboard loaded"]) --> LoadMe["GET /api/auth/me + GET /api/templates"]
  LoadMe --> Filter["Filter by All Boards, Workspace Tab, Shared with me, or Search"]
  Filter --> CreateChoice{"User chooses"}
  CreateChoice -->|"+ New Blank Board"| Blank["POST /api/boards workspaceId -> Untitled with timestamp"]
  CreateChoice -->|"Click Template Card"| Clone["POST /api/boards templateId -> Tx clones objects_json"]
  Blank --> OpenBoard["Navigate to /board/boardId"]
  Clone --> OpenBoard
```

### 7.2 API Request & Centralized Error Flow

```mermaid
flowchart TD
  HTTP(["Incoming /api/* Request"]) --> JSONParse["express.json 1mb parser"]
  JSONParse --> RouteMatch["Matched Feature Router"]
  RouteMatch --> AuthCheck{"requireAuth needed?"}
  AuthCheck -->|Yes| BearerOK{"Valid non-expired SHA-256 session?"}
  BearerOK -->|No| E401["401 JSON error"]
  BearerOK -->|Yes| RoleCheck{"requireBoardRole needed?"}
  AuthCheck -->|No| AsyncWrap["asyncHandler controller"]
  RoleCheck -->|Yes| MemberOK{"board_members role at least minRole?"}
  RoleCheck -->|No| AsyncWrap
  MemberOK -->|No| E403["403 JSON error"]
  MemberOK -->|Yes| AsyncWrap
  AsyncWrap --> SvcExec["Service validates and queries MySQL"]
  SvcExec -->|Handled domain status| ClientResp["200, 201, 400, 403, 404, or 409 JSON"]
  SvcExec -->|Unhandled Error thrown| ErrMW["errorMiddleware -> console.error + 500 Internal server error"]
```
