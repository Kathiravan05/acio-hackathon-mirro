# Mirro Architecture

## Overview
- **Frontend:** HTML + CSS + JavaScript (clean Express routes, no `.html` in URLs)
- **Backend:** Node.js + Express on port 3000
- **Database:** MySQL (users, sessions, boards, board_members, board_objects)
- **Planned:** Yjs CRDT over WebSocket (`/ws`), IndexedDB offline cache, async Gemini AI worker

## Roles (stored per board in `board_members`)
`owner` | `editor` | `commenter` | `viewer`
