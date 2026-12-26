# M1 Sequence Diagram: Auth, Workspaces, Boards & RBAC

Compact diagrams (3–4 participants, short labels) covering signup/login, workspace & board creation, and server-side role enforcement.

## 1. Signup, Auto-Workspace & Login

```mermaid
sequenceDiagram
  autonumber
  actor User as User
  participant API as Auth API
  participant DB as MySQL

  User->>API: POST /api/auth/signup
  API->>DB: Insert user + workspace
  API->>DB: Insert hashed session
  API-->>User: 201 token + user
  User->>API: POST /api/auth/login
  API->>DB: Verify password + session
  API-->>User: 200 token + user
```

## 2. Workspaces & Boards

```mermaid
sequenceDiagram
  autonumber
  actor Owner as Owner
  participant API as WS & Board API
  participant DB as MySQL

  Owner->>API: POST /api/workspaces
  API->>DB: Insert workspace + member
  API-->>Owner: 201 workspace
  Owner->>API: POST /api/boards
  API->>DB: Insert board (template)
  API->>DB: Add owner role + log
  API-->>Owner: 201 boardId
```

## 3. Server-Side Role Enforcement (RBAC)

```mermaid
sequenceDiagram
  autonumber
  actor User as Editor / Viewer
  participant MW as auth.middleware
  participant DB as MySQL
  participant Svc as Board / Object API

  User->>MW: Request + Bearer token
  MW->>DB: Check session + board role
  DB-->>MW: role (owner..viewer)
  alt Role too low
    MW-->>User: 403 Forbidden
  else Role allowed
    MW->>Svc: Forward request
    Svc-->>User: 200 / 201 success
  end
```

[← Back to UML & Workflows](../workflows.md)
