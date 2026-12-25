# Sequence Diagram — Batch Mutation & Undo Transaction

Shows validation, transactional SQL updates/deletes, activity logging, and client `UndoManager` state updates for batch canvas operations.

```mermaid
sequenceDiagram
  autonumber
  participant Canvas as Canvas<br/>(interactions.js)
  participant Undo as UndoManager<br/>(core/undo.js)
  participant API as Express<br/>+ AuthMW
  participant Svc as object.service.js
  participant DB as MySQL Tx

  Canvas->>API: POST /boards/:id/objects/batch
  API->>API: requireAuth + requireBoardRole('editor')
  API->>Svc: batchMutateBoardObjects()
  Svc->>Svc: validateBatchPayload() (max 500)
  alt Validation fails
    Svc-->>API: 400 Bad Request
    API-->>Canvas: JSON error (no DB call)
  else Valid batch
    Svc->>DB: beginTransaction()
    loop Each update item
      Svc->>DB: SELECT + UPDATE board_objects
    end
    opt deleteIds non-empty
      Svc->>DB: DELETE FROM board_objects
    end
    Svc->>DB: UPDATE boards.updated_at + COMMIT
    Svc->>DB: logActivity() (best-effort)
    Svc-->>API: 200 ok, updated, deleted
    API-->>Canvas: Apply response + inverse Undo
    Canvas->>Undo: push undo and redo handlers
  end
```

[← Back to System Design](../system-design.md)
