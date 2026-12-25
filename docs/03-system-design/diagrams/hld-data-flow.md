# High-Level Design (HLD) & Data Flow Diagram

End-to-end request lifecycle across browser client, Express 5 modular monolith, and MySQL 8 / MariaDB.

```mermaid
flowchart TD
  Client["Browser Client<br/>HTML + Modular CSS/JS + Canvas 2D"]
  Express["Express 5 Modular Monolith<br/>server.js -> src/app.js -> 9 Modules"]
  MySQL[("MySQL 8 / MariaDB<br/>11 Tables - pool limit 5")]

  Client -->|"1. HTTPS JSON + Bearer Token"| Express
  Express -->|"2. requireAuth + requireBoardRole"| Express
  Express -->|"3. Service + Parameterized SQL / Tx"| MySQL
  MySQL -->|"4. Result Rows"| Express
  Express -->|"5. JSON Payload / Clean HTML"| Client
```

[← Back to System Design](../system-design.md)
