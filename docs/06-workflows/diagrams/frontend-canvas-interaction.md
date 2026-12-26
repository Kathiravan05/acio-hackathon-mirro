# Component Diagram — Frontend Canvas Interaction

Relationships among the modular browser scripts under `public/js/board/`.

```mermaid
flowchart TD
  Init["board/init.js"] --> State["board/state.js"]
  Init --> Sync["board/api-sync.js"]
  Init --> Presence["board/presence.js<br/>(avatars, cursors, selection, transforms)"]
  Sync <--> RT["board/realtime-sync.js<br/>(WS + offline queue + UndoManager)"]
  RT --> Yjs["vendor/yjs.min.js<br/>(Y.Doc CRDT runtime)"]
  RT --> Presence
  Interactions["board/interactions.js"] --> Hit["board/hit-testing.js"]
  Interactions --> Geom["board/geometry.js"]
  Interactions --> Editor["board/editor.js"]
  Interactions --> Layers["board/layers-stack.js"]
  Interactions --> Sync
  Interactions --> Presence
  Editor --> Render["board/renderer.js"]
  Layers --> Render
  Sync --> Render
  Presence --> Render
```

[← Back to UML & Workflows](../workflows.md)
