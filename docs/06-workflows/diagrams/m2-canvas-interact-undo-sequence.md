# M2 Sequence Diagram: Pan/Zoom, Edit & Per-User Undo/Redo

Compact diagrams showing client-side infinite canvas navigation, object select/move/resize, and isolated per-user undo/redo.

## 1. Infinite Pan & Zoom (Canvas 2D)

```mermaid
sequenceDiagram
  autonumber
  actor User as User
  participant Input as interactions.js
  participant State as Viewport State
  participant Draw as renderer.js

  User->>Input: Wheel zoom / drag pan
  Input->>State: Update panX, panY, zoom
  State-->>Draw: Schedule repaint
  Draw->>Draw: Transform + redraw HiDPI
  Draw-->>User: Smooth canvas frame
```

## 2. Select, Move & Resize

```mermaid
sequenceDiagram
  autonumber
  actor User as Editor
  participant UI as Canvas UI
  participant RT as Y.Doc + Presence
  participant Srv as Server (WS)

  User->>UI: Select & drag handle
  UI->>RT: Send preview (32ms)
  RT-->>Srv: presence:transform
  User->>UI: Release pointer
  UI->>RT: Commit final x,y,w,h
  RT->>Srv: yjs:update (clientSeq)
```

## 3. Undo & Redo (Per User)

```mermaid
sequenceDiagram
  autonumber
  actor User as Editor
  participant UM as UndoManager
  participant YDoc as Local Y.Doc
  participant Srv as WS + Y.Doc

  User->>UM: Press Ctrl+Z
  UM->>YDoc: Revert own last edit
  YDoc-->>User: Re-render canvas
  YDoc->>Srv: yjs:update (undo delta)
  User->>UM: Press Ctrl+Y
  UM->>YDoc: Re-apply own edit
  YDoc->>Srv: yjs:update (redo delta)
```

[← Back to UML & Workflows](../workflows.md)
