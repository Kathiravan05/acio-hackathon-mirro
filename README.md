# Mirro — Realtime Collaborative Whiteboard

An infinite collaborative whiteboard built with HTML, CSS, JavaScript, Node.js (Express), and MySQL.

## Setup (Local)
1. `npm install`
2. `cp .env.example .env` and set your local MySQL credentials
3. Run `sql/schema.sql` in MySQL
4. `node --max-old-space-size=256 server/server.js`

## Feature Status
- [ ] Release 1: Signup/Login, empty dashboard, create & save sticky note
- [ ] Release 2: Infinite Canvas 2D, shapes, connectors, RBAC, share links, eval hooks
- [ ] Release 3: Yjs CRDT realtime sync, offline merge, snapshots & version history
- [ ] Release 4: Comments, mentions, async Gemini AI facilitator, PNG/SVG/PDF export

## AI Usage Log
*(Updated as AI features are implemented.)*
