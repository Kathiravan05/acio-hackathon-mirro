# Activity Diagram — Login & Safe Redirect Flow

Shows `sessionStorage` token check, password verification, SHA-256 session storage, and safe relative `?next=` redirect validation.

```mermaid
flowchart TD
  Visit(["Open /login or protected page"]) --> HasToken{"Token in<br/>sessionStorage?"}
  HasToken -->|No| Submit["Submit email + password<br/>-> POST /api/auth/login"]
  Submit --> Lookup["findUserByEmailWithHash"]
  Lookup --> Verify{"User found and<br/>scrypt verified?"}
  Verify -->|No| FailLog["logUserAudit auth.login_failed<br/>-> 401 Invalid credentials"]
  Verify -->|Yes| Issue["Save SHA-256 session<br/>-> logUserAudit auth.login<br/>-> 200 token and user"]
  Issue --> SaveStore["apiSetToken in sessionStorage"]
  SaveStore --> NextCheck{"Valid relative ?next=<br/>(starts / not //)?"}
  NextCheck -->|Yes| GoNext["Redirect to next target<br/>(e.g. /share/token)"]
  NextCheck -->|No| GoDash["Redirect to /dashboard"]
  HasToken -->|Yes| GoDash
```

[← Back to UML & Workflows](../workflows.md)
