# Sequence Diagram — Canvas Object Creation & Rendering

Shows client tool interaction, Express auth/role validation, MySQL persistence, Undo registration, and Canvas 2D redraw.

```mermaid
sequenceDiagram
  autonumber
  participant User as Collaborator
  participant Client as Canvas UI<br/>(interactions + sync)
  participant API as Express Router<br/>+ Auth Middleware
  participant Svc as object.service.js
  participant DB as MySQL<br/>(board_objects)

  User->>Client: Click or drag shape tool (S R O D T L F)
  Client->>API: POST /boards/:id/objects (Bearer token)
  API->>DB: requireAuth + requireBoardRole('editor')
  API->>Svc: createBoardObject()
  Svc->>Svc: validateObjectStyleFields + clamp bounds
  Svc->>DB: SELECT MAX(z_index) + INSERT board_objects
  Svc->>DB: UPDATE boards.updated_at + INSERT activity_logs
  Svc-->>Client: 201 id and created object
  Client->>Client: Push object, push Undo, requestDraw (renderer.js)
```

[← Back to UML & Workflows](../workflows.md)
