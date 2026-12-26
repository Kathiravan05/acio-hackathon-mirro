# High-Level Design (HLD) & Data Flow Diagram

End-to-end request lifecycle across browser client, Express 5 modular monolith, and MySQL 8 / MariaDB.

```mermaid
flowchart TD
  Client["Browser Client<br/>HTML + Modular CSS/JS + Canvas 2D + Yjs"]
  Express["Express 5 REST API<br/>src/app.js -> 10 HTTP Modules (incl. History)"]
  Realtime["WS + Yjs Room Manager<br/>realtime.gateway + realtime.rooms"]
  MySQL[("MySQL 8 / MariaDB<br/>14 Tables - pool limit 5")]

  Client -->|"HTTPS JSON + Bearer Token"| Express
  Client <-->|"WS /ws/boards/:id (Yjs Deltas + Presence)"| Realtime
  Express -->|"SQL Tx + Notify / Restore Active Room"| Realtime
  Express -->|"Parameterized SQL / Versions / Compaction"| MySQL
  Realtime -->|"Snapshot Seed + Debounced Flush & Delta Log"| MySQL
```

[← Back to System Design](../system-design.md)
