# M5: Threaded Comments & `@mentions` Sequence

Split into two compact sequences (4 participants max) so every step renders large and readable on GitHub.

## A. Post Comment / Reply with `@mention` Validation & Live Sync

```mermaid
sequenceDiagram
  autonumber
  participant UI as Board UI
  participant API as Comments API
  participant DB as MySQL
  participant WS as WS Gateway

  UI->>API: POST /comments (body, anchor)
  API->>DB: Verify role >= commenter
  API->>DB: Load board_members
  alt Non-member, self, or ambiguous dup name
    API-->>UI: 400 validation error
  else Valid (@all expands excl. author)
    API->>DB: Insert board_comments
    API->>WS: Broadcast comment:created
    WS-->>UI: Live pin, @ badge + thread update
    API->>DB: Insert notifications (tagged/replied)
    API->>WS: notifyUser(recipientId)
    WS-->>UI: Live bell badge update
    API-->>UI: 201 Created (comment)
  end
  Note over UI,WS: Version restore broadcasts comment:reload to all tabs
```

## B. Resolve, Edit & Delete Thread

```mermaid
sequenceDiagram
  autonumber
  participant UI as Board UI
  participant API as Comments API
  participant DB as MySQL
  participant WS as WS Gateway

  Note over UI,WS: Resolve / Reopen (Commenter+)
  UI->>API: PATCH /:id/resolve
  API->>DB: Update is_resolved
  API->>WS: Broadcast comment:resolved
  API-->>UI: 200 OK (comment)

  Note over UI,WS: Edit / Delete (Author or Owner)
  UI->>API: PATCH or DELETE /:id
  API->>DB: Check authorId or role=owner
  alt Allowed
    API->>DB: Update or Delete row
    API->>WS: Broadcast updated/deleted
    API-->>UI: 200 OK
  else Not author/owner
    API-->>UI: 403 Forbidden
  end
```

[← Back to UML & Workflows](../workflows.md)
