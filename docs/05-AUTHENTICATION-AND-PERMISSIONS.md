# 05 — Authentication and Permissions

## 1. Overview
Mirro enforces authentication and role-based access control (RBAC) strictly on the server across every REST route and WebSocket connection. Client-side UI hiding is strictly a convenience.

Primary source files:
- `src/modules/authentication/auth.routes.js`, `auth.controller.js`, `auth.service.js`, `auth.model.js`, `auth.validation.js`
- `src/middleware/auth.middleware.js`
- `src/modules/workspaces/workspace.routes.js`, `workspace.service.js`, `workspace.model.js`
- `src/modules/boards/board.routes.js`, `board.service.js`, `board.model.js`
- `src/modules/sharing/share.routes.js`, `share.service.js`, `share.model.js`
- `src/utils/crypto.js`
- `src/constants/board.constants.js`

## 2. Authentication Lifecycle
- **Signup (`POST /api/auth/register` or `/api/auth/signup`):** Validates name, email, and password; hashes password using salted `scrypt` (`hashPassword` in `src/utils/crypto.js`); assigns an avatar color from `USER_COLORS`; creates a session token (random bytes); stores **only its SHA-256 hash** (`token_hash`) in `sessions` with `expires_at = Date.now() + 7 days`.
- **Login (`POST /api/auth/login`):** Looks up user by lowercased email, verifies `scrypt` password hash with timing-safe comparison, inserts a new session row, logs `auth.login` (or `auth.login_failed` on mismatch) into `user_audit_logs`, and returns `{ token, user }`.
- **Logout (`POST /api/auth/logout`):** Deletes the hashed session row from `sessions` and logs `auth.logout`.
- **Current User (`GET /api/auth/me`):** Returns the authenticated user's profile (`id`, `name`, `email`, `color`) without exposing `password_hash`.
- **Client Token Handling (`public/js/core/api.js`):** Stores the token in `sessionStorage` (`mirro_token`) and sends `Authorization: Bearer <token>` on every API call. WebSocket connections pass the token via upgrade query parameter / auth handler (`realtime.auth.js`).

## 3. Token Validation & RBAC Middleware
In `src/middleware/auth.middleware.js`:
1. `requireAuth` extracts the Bearer token, hashes it with SHA-256, queries `sessions JOIN users`, rejects missing/expired tokens with `401 Unauthorized`, and attaches `req.user`.
2. `requireBoardRole(minRole)` (and `requireBoardAccess(minRole)` combining both) fetches the board row (`404` if missing), checks `board.owner_id === req.user.id` (automatically `owner`), otherwise checks `board_members.role` (`403` if absent or lower rank than `minRole`).
3. Numeric rank hierarchy (`ROLE_RANK` in `src/constants/board.constants.js`):
   - `viewer` = 1
   - `commenter` = 2
   - `editor` = 3
   - `owner` = 4

## 4. Workspaces & Share Links
- **Workspaces:** Users can create, list, rename, and delete workspaces they own (`workspace_members` tracks `owner` / `member`). Deleting a workspace sets `boards.workspace_id` to `NULL` so boards are never accidentally wiped.
- **Share Links (`share_links`):** Owners generate expiring invite links scoped to `editor`, `commenter`, or `viewer` (`ALLOWED_SHARE_ROLES` blocks escalating to `owner`). Links can be previewed unauthenticated (`GET /api/share/:token`) and redeemed authenticated (`POST /api/share/:token/join`).
- **Live Access Updates:** When an owner changes a member's role or removes them (`sharing/share.service.js`), the gateway broadcasts `access:updated` / `access:revoked` (and closes removed sockets live).

## 5. Permission Matrix

| Action / Endpoint | Unauthenticated | Viewer | Commenter | Editor | Owner |
|---|:---:|:---:|:---:|:---:|:---:|
| Preview share link (`GET /api/share/:token`) | Yes | Yes | Yes | Yes | Yes |
| Join share link (`POST /api/share/:token/join`) | No | Yes | Yes | Yes | Yes |
| View board objects, logs, versions, comments, AI jobs & usage | No | Yes | Yes | Yes | Yes |
| Run AI Board Summary (drawer only, no canvas cards) | No | Yes | Yes | Yes | Yes |
| Create/edit/resolve/delete comments & `@mentions` | No | No | Yes | Yes | Yes |
| Run AI Design Critique & undo/redo critique comments | No | No | Yes | Yes | Yes |
| Create/edit/delete canvas objects (REST & WS CRDT) | No | No | No | Yes | Yes |
| Change board background (`PATCH .../background`) | No | No | No | Yes | Yes |
| Save manual version & restore version history | No | No | No | Yes | Yes |
| Run AI Cluster, Diagram, Summary-to-canvas, Voice | No | No | No | Yes | Yes |
| Undo/Redo AI canvas edits | No | No | No | Yes | Yes |
| Rename/delete board (`PATCH`/`DELETE /api/boards/:boardId`) | No | No | No | No | Yes |
| Manage members & share links (`/members`, `/share-links`) | No | No | No | No | Yes |
| Trigger manual compaction (`POST .../compact`) | No | No | No | No | Yes |

## 6. Security Properties
- Passwords hashed with salted `scrypt`; raw passwords and session tokens are never logged.
- Share links cannot grant `owner` role (`ALLOWED_SHARE_ROLES`).
- Unauthenticated or unauthorized WebSocket upgrades are rejected before room attachment.
- Error responses use clean `400`, `401`, `403`, `404`, `409` status codes without leaking stack traces or SQL details.

## 7. Authentication & Role Flow Diagrams

```mermaid
sequenceDiagram
    actor User
    participant Client as Browser Client
    participant API as Express Auth Routes
    participant DB as MySQL

    User->>Client: Submit email and password
    Client->>API: POST /api/auth/login
    API->>DB: SELECT user by email
    alt Invalid credentials
        API->>DB: INSERT auth.login_failed audit log
        API-->>Client: 401 Invalid credentials
    else Valid credentials
        API->>DB: INSERT hashed token into sessions
        API->>DB: INSERT auth.login audit log
        API-->>Client: 200 token and user profile
    end
```

```mermaid
sequenceDiagram
    participant Client as Browser Client
    participant MW as auth.middleware.js
    participant DB as MySQL
    participant Svc as Board Feature Service

    Client->>MW: Request with Bearer token
    MW->>DB: Lookup SHA-256 token hash in sessions
    alt Missing or expired session
        MW-->>Client: 401 Unauthorized
    else Valid session
        MW->>DB: Check boards.owner_id and board_members.role
        alt Insufficient rank
            MW-->>Client: 403 Forbidden
        else Authorized
            MW->>Svc: Forward with req.user and req.boardRole
            Svc-->>Client: 200 or 201 JSON response
        end
    end
```

For full standalone sequence diagrams of registration, login, workspace creation, board creation, RBAC checks, and share-link access, see **SD-01 through SD-06** in [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md).

## Related Documentation
- [04-DATABASE-DOCUMENTATION.md](./04-DATABASE-DOCUMENTATION.md)
- [10-API-DOCUMENTATION.md](./10-API-DOCUMENTATION.md)
- [16-SEQUENCE-DIAGRAMS.md](./16-SEQUENCE-DIAGRAMS.md)
