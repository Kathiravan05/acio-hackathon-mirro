# Workflow — Workspace & Template Board Creation Journey

User journey from loading `/dashboard` to opening a new blank or template-seeded board.

```mermaid
flowchart TD
  Dash(["Dashboard loaded"]) --> LoadMe["GET /api/auth/me<br/>+ GET /api/templates"]
  LoadMe --> Filter["Filter by All Boards,<br/>Workspace, Shared, or Search"]
  Filter --> CreateChoice{"User chooses"}
  CreateChoice -->|New Blank Board| Blank["POST /api/boards<br/>creates Untitled board"]
  CreateChoice -->|Click Template Card| Clone["POST /api/boards<br/>clones template objects_json"]
  Blank --> OpenBoard["Navigate to /board/boardId"]
  Clone --> OpenBoard
```

[← Back to UML & Workflows](../workflows.md)
