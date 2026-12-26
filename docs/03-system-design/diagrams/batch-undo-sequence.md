# Sequence Diagram — Batch Mutation & Undo Transaction

Shows validation, transactional SQL updates/deletes, activity logging, and client `UndoManager` state updates for batch canvas operations.

```mermaid
sequenceDiagram
  autonumber
  actor User as User / Canvas
  participant Undo as Undo List
  participant Server as Server API
  participant DB as MySQL

  User->>Server: Save change(s) (1 action or grouped batch)
  Server->>Server: Check login, role & valid data
  alt Invalid request
    Server-->>User: Error (nothing changed)
  else Valid
    Server->>DB: Save all changes together (Transaction)
    DB-->>Server: Saved
    Server-->>User: Success (200 OK)
    User->>Undo: Add 1 step to Undo list
  end

  User->>Undo: Press Undo (Ctrl+Z) / Redo (Ctrl+Y)
  Undo-->>User: Revert or restore last 1 step
  User->>Server: Send reverted change(s)
  Server->>DB: Update board in MySQL
  DB-->>Server: Saved
  Server-->>User: Confirmed (live synced to peers)
```

### How Undo & Redo Works
- Every change you make (add, move, edit text, change color, delete) is saved as one step in your **Undo list**.
- **Undo (`Ctrl+Z`)** steps back **one action at a time** — and only undoes **your** actions, never a teammate's.
- **Redo (`Ctrl+Y` / `Ctrl+Shift+Z`)** brings back the action you just undid (cleared if you make a new change after undoing).
- Moving or changing multiple selected items **together** counts as **one** action, so one Undo reverts them all together.

[← Back to System Design](../system-design.md)
