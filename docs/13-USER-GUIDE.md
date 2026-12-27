# 13 — User Guide

This guide walks end users through every implemented feature in Mirro. *(No fabricated screenshots are included.)*

## 1. Sign Up & Log In
1. Open `/signup` to create an account with your name, email, and password (or `/login` if you already have one).
2. You are redirected to the **Dashboard** (`/dashboard`).

## 2. Workspaces & Boards (`/dashboard`)
The dashboard is organized into two tabs so templates do not clutter your board list:
- **My Boards tab:** Filter by workspace (`All`, your workspaces, or `Shared`), search by name, switch between **Grid** and **List** views, and click any board card to open it. Use a card's **⋯** menu to rename, move to another workspace, or delete.
- **Templates tab:** Start immediately from 4 pre-built templates (`Sprint Retrospective`, `User Journey Map`, `System Design Architecture`, `Brainstorm & AI Cluster`).
- **New Workspace / Board:** Click **+ New board** or create/rename/delete workspaces in the workspace bar.
- **Notifications & Activity:** Click the **bell icon** for live `@mentions`/invites or **Activity** for your private audit log.

## 3. Sharing & Permissions
Inside a board, click **Share** (Owners only):
- Invite collaborators by email with role **Editor**, **Commenter**, or **Viewer**.
- Create expiring **Share Links** and copy the `/share/:token` URL to invite teammates.
- Role changes and member removals apply live to open browser sessions.

## 4. Using the Infinite Canvas (`/board/:boardId`)
- **Pan:** Press **`H`** (or hold **`Space`**) and drag, or scroll.
- **Zoom:** Use bottom-right **− / 100% / + / Fit** controls (`Ctrl+-`, `Ctrl++`, `Ctrl+0`).
- **Create Objects:** Use the left rail tools — Sticky Note (`S`), Rectangle (`R`), Ellipse (`O`), Half Circle (`D`), Text (`T`), Connector (`L`), Frame (`F`).
- **Edit Text:** Double-click any object or press **`Enter`**.
- **Select & Multi-Select (`V`):** Click, `Shift+Click`, or drag a selection box. Right-click or `Alt+Click` overlapping items to pick from the stack.
- **Style & Arrange:** Use the floating selection bar to change colors, fonts, alignment, rotation (`+45°` or top handle), flip, and layer order (`Ctrl+]` / `Ctrl+[`).
- **Undo / Redo:** Click topbar Undo/Redo or press **`Ctrl+Z` / `Ctrl+Y`** (reverts only your own edits unless the latest change was an AI job).
- **Board Menu (`⋯`):** Change background color, open **Layers**, open **Version history**, view **Activity log**, or **Export** as PNG, SVG, or PDF.

## 5. Realtime Collaboration & Offline Mode
- Active collaborators appear as avatars in the topbar, with live cursors, selections, and drag previews on the canvas.
- If your internet drops, keep editing — changes save locally in your browser and automatically merge once reconnected.

## 6. Version History
1. Open **⋯ → Version history**.
2. Click **Save version** to capture a named restore point.
3. Click **Restore** on any past snapshot (Mirro automatically saves a safety backup of the current board first).

## 7. Comments, Threads, `@mentions` & Notifications
1. Select an object and click **Comment** (or click the **Comments** icon in the topbar).
2. Type `@` to mention a board member.
3. Click **Reply** on any comment to continue the thread, toggle **Show/Hide replies**, or mark a thread **Resolved**.
4. Check the **bell icon** in the topbar to jump to unread `@mentions`, replies, or invites.

## 8. AI Facilitator (`AI` Button)
Open the **AI** drawer in the topbar to access 5 tabs:
- **Cluster (`editor`+):** Select 2+ sticky notes on the canvas, add optional guidance, and click **Cluster Selected Stickies**. Notes move into theme-tinted labeled frames without covering unselected items.
- **Diagram (`editor`+):** Describe a system or pick an example prompt to generate editable shapes and connector arrows.
- **Summary (`viewer`+):** Summarize the board into overview, themes, decisions, action items, and open questions (editors can also check **Also add summary & action items onto canvas** to pin cards onto the board — undoable only when added to the canvas).
- **Critique (`commenter`+):** Review the board for reliability, scalability, or security risks and post pinned critique comments.
- **Voice (`editor`+):** Record from your microphone or paste a transcript. Choose **Auto** (detects diagram vs. sticky-note requests automatically, e.g. *"create sequence diagram for WhatsApp last seen"*), **Diagram**, or **Sticky notes**.

While an AI task is running:
- **Your own** AI action buttons (including **Record Voice**) lock automatically and show a live elapsed timer (`AI in progress... (4s)`) to prevent accidental duplicate clicks. Other collaborators' buttons remain unlocked so multiple users can run AI tasks concurrently.
- Active job cards show a pulsing indicator, animated striped progress bar, and live percentage (or `queued`). A 3-second polling fallback keeps the drawer updated if a WebSocket event is missed.
- Every job card shows who started it (`By You` or `By <Name>`). Only the user who started a `queued` or `running` job sees the **Cancel** button.
- Every completed card in **Recent AI Runs** displays a specific title (e.g. `Diagram · URL Shortener`, `Cluster · 6 notes`), context line, latency, and token count.
- Click **Undo** / **Redo** on any applicable job card to revert or restore the AI edit live for everyone (read-only summaries without canvas cards cannot be undone).

## Related Documentation
- [01-PROJECT-OVERVIEW.md](./01-PROJECT-OVERVIEW.md)
- [12-DEPLOYMENT-GUIDE.md](./12-DEPLOYMENT-GUIDE.md)
