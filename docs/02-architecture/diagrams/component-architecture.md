# Component Architecture Diagram

Shows how the HTML pages, shared browser helpers, and 9 canvas modules map to the 9 Express backend domain modules.

```mermaid
flowchart LR
  subgraph Client["Browser Client"]
    direction TB
    AuthPages["login / signup / share HTML"]
    DashPage["dashboard.html + dashboard.js"]
    BoardPage["board.html + 9 Canvas modules<br/>(state, geometry, renderer, hit-testing,<br/>api-sync, layers-stack, editor, interactions, init)"]
    ApiHelper["core/api.js<br/>(Bearer client)"]
    UIHelpers["core/undo.js + components/<br/>(confirm, share, logs)"]

    AuthPages --> ApiHelper
    DashPage --> ApiHelper
    DashPage --> UIHelpers
    BoardPage --> ApiHelper
    BoardPage --> UIHelpers
  end

  subgraph Server["Express 5 Backend Modules (src/modules/)"]
    direction TB
    M1["health &amp; authentication<br/>(signup, login, logout, me)"]
    M2["workspaces &amp; templates<br/>(Personal seed, CRUD, active templates)"]
    M3["boards &amp; objects<br/>(CRUD, bg, 7 shapes, batch Tx)"]
    M4["sharing &amp; logs<br/>(RBAC members, share_links, audit)"]
    M5["eval<br/>(env-gated grader fixture)"]
  end

  ApiHelper --> M1
  ApiHelper --> M2
  ApiHelper --> M3
  ApiHelper --> M4
  ApiHelper --> M5
```

[← Back to Software Architecture](../architecture.md)
