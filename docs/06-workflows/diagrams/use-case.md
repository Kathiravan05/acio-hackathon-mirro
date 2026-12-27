# Use Case Diagram

Overview of actors (`Visitor`, `Member`, `Viewer`, `Commenter`, `Editor`, `Owner`, `Eval Runner`) and core system capabilities across **Milestones M1–M5**.

```mermaid
flowchart TB
  subgraph Access["M1: Identity, Workspaces &amp; Access"]
    direction TB
    Guest(["Visitor"]) --> UC1["Sign Up / Log In / Log Out"]
    Guest --> UC2["Preview Invite (/share/:token)"]
    Member(["Member"]) --> UC3["Manage Workspaces &amp; Boards"]
    Member --> UC4["Private Audit Logs &amp; Bell Inbox"]
  end

  subgraph Collab["M2–M5: Board Canvas &amp; Collaboration"]
    direction TB
    Viewer(["Viewer"]) --> UC5["View Canvas, Live Cursors &amp; Comments"]
    Viewer --> UC6["Inspect Activity Feed &amp; History"]
    Commenter(["Commenter"]) --> UC7["Post, Reply, @mention &amp; Resolve Comments"]
    Editor(["Editor"]) --> UC8["Draw, Style, Rotate, Mirror &amp; Undo/Redo"]
    Editor --> UC9["Live CRDT Sync &amp; Save/Restore Versions"]
    Owner(["Owner"]) --> UC10["Manage Collaborators, Roles &amp; Share Links"]
    Owner --> UC11["Compact Snapshots &amp; Moderate Comments"]
  end

  subgraph Eval["Testing &amp; Evaluation"]
    direction TB
    Grader(["Eval Runner"]) --> UC12["Provision Eval Session (ENABLE_EVAL_HOOKS)"]
  end
```

[← Back to UML & Workflows](../workflows.md)
