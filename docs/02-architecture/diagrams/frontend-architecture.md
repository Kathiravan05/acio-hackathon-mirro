# Frontend Architecture Diagram

`public/board.html` loads classic `<script>` tags sequentially so shared `window.*` symbols, `vendor/yjs.min.js`, and the 11 Canvas modules initialize in deterministic order without a bundler.

```mermaid
flowchart TD
  subgraph Step1["1. Page &amp; Shared Helpers"]
    HTML["board.html (auth-pending guard + presence stack)"]
    CSS["CSS: style.css + board/layout, toolbar, layers-stack, selection-bar, share-access, comments-notifications"]
    Core["core/api.js, core/undo.js, confirm, share, logs, history, comments, notifications, vendor/yjs.min.js"]
    HTML --> CSS
    HTML --> Core
  end

  subgraph Step2["2. Canvas State &amp; Rendering"]
    B1["board/state.js (state, tool, zoom, peers)"]
    B2["board/geometry.js (bounds, mirror, fonts)"]
    B3["board/renderer.js (HiDPI Canvas + cursors)"]
    B4["board/hit-testing.js (shape/handle/edge hits)"]
    B1 --> B2 --> B3 --> B4
  end

  subgraph Step3["3. CRDT Sync, Presence &amp; Boot"]
    B4B["board/realtime-sync.js (Yjs CRDT + WS + UndoManager)"]
    B4C["board/presence.js (avatars + 35ms cursors)"]
    B5["board/api-sync.js (CRDT + REST fallback)"]
    B6["board/layers-stack.js (z_index + hidden picker)"]
    B7["board/editor.js + interactions.js"]
    B9["board/init.js (auth + WS boot)"]
    B4B --> B4C --> B5 --> B6 --> B7 --> B9
  end

  Step1 --> Step2 --> Step3
```

[← Back to Software Architecture](../architecture.md)
