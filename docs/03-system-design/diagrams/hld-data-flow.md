# High-Level Design (HLD) & Data Flow Diagram

End-to-end request lifecycle across browser client, Express 5 modular monolith, and MySQL 8 / MariaDB.

```mermaid
flowchart TD
  Client["Browser Client<br/>HTML + Modular CSS/JS + Canvas 2D + Yjs"]
  Express["Express 5 REST API<br/>src/app.js -> 9 HTTP Modules"]
  Realtime["WS + Yjs Room Manager<br/>realtime.gateway + realtime.rooms"]
  MySQL[("MySQL 8 / MariaDB<br/>11 Tables - pool limit 5")]

  Client -->|"HTTPS JSON + Bearer Token"| Express
  Client <-->|"WS /ws/boards/:id (Yjs Deltas + Presence)"| Realtime
  Express -->|"SQL Tx + Notify Active Room"| Realtime
  Express -->|"Parameterized SQL / Tx"| MySQL
  Realtime -->|"Lazy Seed + Debounced Tx Flush"| MySQL
```

[← Back to System Design](../system-design.md)
