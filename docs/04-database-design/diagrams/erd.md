# Entity Relationship Diagram (ERD) — Full 11-Table Overview

Left-to-right overview of all 11 tables in `sql/schema.sql`. For even larger close-up views by domain, see:
- [Accounts, Sessions & Workspaces ERD](./erd-accounts-workspaces.md)
- [Boards, Canvas Objects, Sharing & Audit ERD](./erd-boards-canvas-audit.md)

```mermaid
erDiagram
  direction LR
  users ||--o{ sessions : "has"
  users ||--o{ workspaces : "owns"
  users ||--o{ workspace_members : "joins"
  users ||--o{ boards : "owns"
  users ||--o{ board_members : "member"
  users ||--o{ share_links : "creates"
  users ||--o{ activity_logs : "acts"
  users ||--o{ user_audit_logs : "audits"

  workspaces ||--o{ workspace_members : "has"
  workspaces ||--o{ boards : "groups"

  boards ||--o{ board_members : "grants"
  boards ||--o{ board_objects : "contains"
  boards ||--o{ share_links : "shares"
  boards ||--o{ activity_logs : "logs"
  boards ||--o{ user_audit_logs : "refs"

  templates ||--o{ boards : "seeds"

  users {
    varchar id PK
    varchar email UK
  }
  sessions {
    varchar token_hash PK
    varchar user_id FK
  }
  workspaces {
    varchar id PK
    varchar owner_id FK
  }
  workspace_members {
    varchar workspace_id PK
    varchar user_id PK
  }
  boards {
    varchar id PK
    varchar owner_id FK
    varchar workspace_id FK
  }
  board_members {
    varchar board_id PK
    varchar user_id PK
    varchar invited_by FK
  }
  board_objects {
    varchar id PK
    varchar board_id FK
    varchar type
  }
  templates {
    varchar id PK
    tinyint is_active
  }
  share_links {
    varchar token PK
    varchar board_id FK
  }
  activity_logs {
    varchar id PK
    varchar board_id FK
  }
  user_audit_logs {
    varchar id PK
    varchar user_id FK
    varchar board_id FK
  }
```

[← Back to Database Design](../database-design.md)
