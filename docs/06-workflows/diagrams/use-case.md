# Use Case Diagram

Overview of actors (`Visitor`, `Member`, `Editor`, `Owner`, `Eval Runner`) and core system capabilities in Mirro.

```mermaid
flowchart LR
  subgraph Access["Visitor &amp; Member Capabilities"]
    Guest(["Visitor"]) --> UC1["Sign Up / Log In / Log Out"]
    Guest --> UC2["Preview Invite (/share/:token)"]
    Member(["Member"]) --> UC3["Manage Workspaces (Personal, CRUD)"]
    Member --> UC4["Create Board (Blank / Template) &amp; Move"]
    Member --> UC5["View Canvas &amp; Shared Activity Logs"]
    Member --> UC9["Inspect Private Account Audit Logs"]
  end

  subgraph Authoring["Editor, Owner &amp; Eval Capabilities"]
    Editor(["Board Editor"]) --> UC6["Draw, Style, Rotate, Mirror &amp; Layers"]
    Editor --> UC7["Batch Mutate &amp; 50-Step Undo / Redo"]
    Owner(["Board Owner"]) --> UC8["Manage Collaborators &amp; Share Links"]
    Grader(["Eval Runner"]) --> UC10["Provision Eval Session (ENABLE_EVAL_HOOKS)"]
  end
```

[← Back to UML & Workflows](../workflows.md)
