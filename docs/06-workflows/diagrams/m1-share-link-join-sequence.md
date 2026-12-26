# M1 Sequence Diagram: Share Links & Collaborator Join

Renamed from `share-link-join-sequence.md` and split into compact, readable diagrams.

## 1. Create Expiring Share Link

```mermaid
sequenceDiagram
  autonumber
  actor Owner as Owner
  participant API as Share API
  participant DB as MySQL

  Owner->>API: POST /share-links (role)
  API->>DB: Check role = owner
  API->>DB: Insert token + expires_at
  DB-->>API: Saved link
  API-->>Owner: 201 token + URL
```

## 2. Preview & Join Without Downgrade

```mermaid
sequenceDiagram
  autonumber
  actor Guest as Teammate
  participant API as Share API
  participant DB as MySQL

  Guest->>API: GET /api/share/:token
  API->>DB: Fetch board + role
  API-->>Guest: 200 preview
  Guest->>API: POST /share/:token/join
  API->>DB: Check existing role
  alt Existing >= link role
    API-->>Guest: 200 keep currentRole
  else New or lower role
    API->>DB: Upsert member + log
    API-->>Guest: 200 boardId + role
  end
```

[← Back to UML & Workflows](../workflows.md)
