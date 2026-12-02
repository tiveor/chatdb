# Security Policy

ChatDB connects AI agents to real databases, so we treat read-only bypasses as security bugs.

## Supported versions

The latest minor release of `@tiveor/chatdb` receives security fixes.

## Reporting a vulnerability

Report privately through [GitHub Security Advisories](https://github.com/tiveor/chatdb/security/advisories/new). Please include the SQL (or tool call) that demonstrates the issue, the database and version, and what you expected to happen.

We aim to acknowledge reports within 3 business days and to ship a fix or mitigation within 30 days.

## Threat model

In scope:
- SQL that modifies data, schema, or server state through `run_sql`, `ChatDB.query()`/`ask()`, or the CLI while writes are not enabled.
- Bypasses of the statement timeout or row limits that allow resource exhaustion.
- Leaking connection credentials through tool output or logs.

Out of scope:
- Anything possible with `allowWrites: true`.
- Reading data the configured database user is allowed to read. ChatDB is read-only, not an access-control layer: connect with a least-privilege, read-only database role.
