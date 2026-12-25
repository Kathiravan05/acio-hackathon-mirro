# Workflow — API Request & Centralized Error Flow

Request pipeline through Express JSON parsing, authentication, RBAC checks, async handlers, and centralized error middleware.

```mermaid
flowchart TD
  HTTP(["Incoming API Request"]) --> JSONParse["Express JSON 1mb parser"]
  JSONParse --> RouteMatch["Matched Feature Router"]
  RouteMatch --> AuthCheck{"requireAuth needed?"}
  AuthCheck -->|Yes| BearerOK{"Valid non-expired<br/>SHA-256 session?"}
  BearerOK -->|No| E401["401 JSON error"]
  BearerOK -->|Yes| RoleCheck{"requireBoardRole<br/>needed?"}
  AuthCheck -->|No| AsyncWrap["asyncHandler controller"]
  RoleCheck -->|Yes| MemberOK{"board_members role<br/>meets minRole?"}
  RoleCheck -->|No| AsyncWrap
  MemberOK -->|No| E403["403 JSON error"]
  MemberOK -->|Yes| AsyncWrap
  AsyncWrap --> SvcExec["Service validates<br/>and queries MySQL"]
  SvcExec -->|Handled domain status| ClientResp["200, 201, 400, 403,<br/>404, or 409 JSON"]
  SvcExec -->|Unhandled Error thrown| ErrMW["errorMiddleware logs error<br/>and returns 500 JSON"]
```

[← Back to UML & Workflows](../workflows.md)
