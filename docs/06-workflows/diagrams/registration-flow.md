# Activity Diagram — User Registration & Auto-Workspace Flow

Shows input validation, password hashing, session issuance, auto-creation of the `Personal` workspace, and audit logging.

```mermaid
flowchart TD
  Start(["POST /api/auth/register"]) --> Validate["validateSignupInput:<br/>trim name, lowercase email,<br/>check @ and min 6 password"]
  Validate --> ValidOK{"Input valid?"}
  ValidOK -->|No| R400["Return 400 Bad Request"]
  ValidOK -->|Yes| Exists{"userEmailExists?"}
  Exists -->|Yes| R409["Return 409 Conflict"]
  Exists -->|No| Hash["hashPassword:<br/>16B salt + scrypt 64B"]
  Hash --> InsertUser["INSERT INTO users"]
  InsertUser --> MakeSession["makeToken -> SHA-256 hash<br/>-> INSERT sessions (7d)"]
  MakeSession --> EnsureWS["ensureDefaultWorkspace:<br/>create Personal if 0 workspaces"]
  EnsureWS --> Audit["logUserAudit: auth.signup"]
  Audit --> R201["Return 201 token and user"]
```

[← Back to UML & Workflows](../workflows.md)
