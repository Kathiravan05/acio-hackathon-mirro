# Frontend Architecture Diagram

`public/board.html` loads classic `<script>` tags sequentially so shared `window.*` symbols and the 9 Canvas modules initialize in deterministic order without a bundler.

```mermaid
flowchart LR
  subgraph Step1["1. Page &amp; Shared Helpers"]
    direction TB
    HTML["board.html<br/>(auth-pending guard)"]
    CSS["CSS: style.css +<br/>board/layout, toolbar,<br/>layers-stack"]
    Core["1. core/api.js<br/>2. components/confirm.js<br/>3. core/undo.js<br/>4. components/share.js<br/>5. components/logs.js"]
    HTML --> CSS
    HTML --> Core
  end

  subgraph Step2["2. Canvas State &amp; Rendering"]
    direction TB
    B1["6. board/state.js<br/>(state, tool, zoom)"]
    B2["7. board/geometry.js<br/>(bounds, mirror, fonts)"]
    B3["8. board/renderer.js<br/>(HiDPI Canvas + culling)"]
    B4["9. board/hit-testing.js<br/>(shape/handle/edge hits)"]
    B1 --> B2 --> B3 --> B4
  end

  subgraph Step3["3. Sync, Editing &amp; Boot"]
    direction TB
    B5["10. board/api-sync.js<br/>(CRUD + batch sync)"]
    B6["11. board/layers-stack.js<br/>(z_index + hidden picker)"]
    B7["12. board/editor.js<br/>(inline text + styling)"]
    B8["13. board/interactions.js<br/>(drag, rotate, shortcuts)"]
    B9["14. board/init.js<br/>(auth check + load board)"]
    B5 --> B6 --> B7 --> B8 --> B9
  end

  Step1 --> Step2 --> Step3
```

[← Back to Software Architecture](../architecture.md)
