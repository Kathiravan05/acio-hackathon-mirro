# ERD — Accounts, Sessions & Workspaces

Focused close-up view of authentication, active sessions, workspace membership, and workspace-to-board ownership.

```mermaid
erDiagram
  direction LR
  users ||--o{ sessions : "authenticates"
  users ||--o{ workspaces : "owns"
  users ||--o{ workspace_members : "member of"
  users ||--o{ boards : "owns"
  workspaces ||--o{ workspace_members : "has members"
  workspaces ||--o{ boards : "organizes"

  users {
    varchar id PK
    varchar name
    varchar email UK
    varchar color
    varchar password_hash
  }
  sessions {
    varchar token_hash PK
    varchar user_id FK
    bigint expires_at
  }
  workspaces {
    varchar id PK
    varchar name
    varchar owner_id FK
  }
  workspace_members {
    varchar workspace_id PK
    varchar user_id PK
    enum role
  }
  boards {
    varchar id PK
    varchar name
    varchar owner_id FK
    varchar workspace_id FK
    varchar bg_color
  }
```

[← Back to Database Design](../database-design.md) | [Full 14-Table ERD](./erd.md) | [M4 Persistence & Version History ERD](./erd-persistence-history.md)
