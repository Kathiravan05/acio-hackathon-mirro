# Sequence Diagram — Share Link Creation & Collaborator Join

Shows expiring link creation, public link preview, and authenticated join without accidentally downgrading existing higher roles.

```mermaid
sequenceDiagram
  autonumber
  participant Owner as Owner Tab
  participant API as sharing/<br/>share.routes.js
  participant Svc as sharing/<br/>share.service.js
  participant DB as MySQL<br/>(share + members)
  participant Guest as Teammate Tab

  Owner->>API: POST /boards/:id/share-links (editor, 14d)
  API->>Svc: createShareLink()
  Svc->>DB: INSERT share_links (token, role, expires_at)
  Svc-->>Owner: 201 shareLink token, role, expiresAt

  Guest->>API: GET /api/share/:token (public preview)
  API->>Svc: previewShareLink()
  Svc->>DB: SELECT board name, role, creator name
  Svc-->>Guest: 200 boardName, role, sharedByName

  Guest->>API: POST /api/share/:token/join (Bearer token)
  API->>Svc: joinBoardViaShareLink()
  Svc->>DB: Check currentRole in board_members
  alt Existing role at least link role
    Svc-->>Guest: 200 boardId + currentRole (no downgrade)
  else New member or lower role
    Svc->>DB: INSERT/UPDATE board_members + activity_logs
    Svc-->>Guest: 200 boardId + link.role
  end
```

[← Back to UML & Workflows](../workflows.md)
