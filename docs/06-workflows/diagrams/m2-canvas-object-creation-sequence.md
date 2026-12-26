# M2 Sequence Diagram: Canvas Object Creation

Renamed from `canvas-object-creation-sequence.md` and split into two compact, readable diagrams (primary CRDT path + REST fallback).

## 1. Primary Path (Realtime Yjs CRDT)

```mermaid
sequenceDiagram
  autonumber
  actor User as Editor
  participant UI as Canvas + Y.Doc
  participant Srv as WS + RoomManager
  participant DB as MySQL

  User->>UI: Click / drag tool
  UI->>UI: Add to Y.Doc + render
  UI->>UI: Push UndoManager
  UI->>Srv: yjs:update (queue offline)
  Srv->>Srv: Check role >= editor
  Srv-->>UI: yjs:ack
  Srv->>DB: Flush + logs (180ms)
```

## 2. REST Fallback (HTTP / Eval API)

```mermaid
sequenceDiagram
  autonumber
  actor Client as API / Fallback
  participant API as Object API
  participant DB as MySQL
  participant Room as Y.Doc Room

  Client->>API: POST /boards/:id/objects
  API->>DB: Auth + role >= editor
  API->>DB: Insert object + log
  API->>Room: applyRestMutation()
  Room-->>Client: Live WS broadcast
  API-->>Client: 201 id + object
```

[← Back to UML & Workflows](../workflows.md)
