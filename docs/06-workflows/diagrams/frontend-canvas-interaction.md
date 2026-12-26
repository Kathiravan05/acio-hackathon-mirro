# Component Diagram — Frontend Canvas Interaction

Relationships among the modular browser scripts under `public/js/board/`.

```mermaid
flowchart TD
  Init["board/init.js"] --> State["board/state.js"]
  Init --> Sync["board/api-sync.js"]
  Sync <--> RT["board/realtime-sync.js<br/>(Yjs CRDT + WS + UndoManager)"]
  Interactions["board/interactions.js"] --> Hit["board/hit-testing.js"]
  Interactions --> Geom["board/geometry.js"]
  Interactions --> Editor["board/editor.js"]
  Interactions --> Layers["board/layers-stack.js"]
  Interactions --> Sync
  Editor --> Render["board/renderer.js"]
  Layers --> Render
  Sync --> Render
```

[← Back to UML & Workflows](../workflows.md)
