# Component Architecture Diagram

Shows how the HTML pages, shared browser helpers, `vendor/yjs.min.js`, and 11 canvas modules map to the 10 Express backend domain modules.

```mermaid
flowchart TD
  subgraph Client["Browser Client"]
    AuthPages["login / signup / share HTML"]
    DashPage["dashboard.html + dashboard.js"]
    BoardPage["board.html + vendor/yjs.min.js<br/>+ 11 board/ Canvas modules"]
    ApiHelper["core/api.js (Bearer client)"]
    UIHelpers["core/undo.js + components/ (confirm, share, logs)"]

    AuthPages --> ApiHelper
    DashPage --> ApiHelper
    DashPage --> UIHelpers
    BoardPage --> ApiHelper
    BoardPage --> UIHelpers
  end

  subgraph Server["Express 5 Backend Modules (src/modules/)"]
    M1["health &amp; authentication<br/>(signup, login, logout, me)"]
    M2["workspaces &amp; templates<br/>(Personal seed, CRUD, templates)"]
    M3["boards &amp; objects<br/>(CRUD, bg, 7 shapes, batch Tx)"]
    M4["sharing &amp; logs<br/>(RBAC members, share_links, audit)"]
    M5["eval<br/>(env-gated grader fixture)"]
    M6["realtime<br/>(WS gateway, auth, Y.Doc rooms, sync, presence)"]
  end

  ApiHelper --> M1
  ApiHelper --> M2
  ApiHelper --> M3
  ApiHelper --> M4
  ApiHelper --> M5
  BoardPage -. "WS /ws/boards/:boardId" .-> M6
  M3 -. "applyRestMutation" .-> M6
```

[← Back to Software Architecture](../architecture.md)
