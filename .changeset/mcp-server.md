---
"@tiveor/chatdb": minor
---

Add `chatdb mcp`, a read-only MCP server for Claude Code, Claude Desktop, Cursor and VS Code (`npx -y @tiveor/chatdb mcp --demo`). Queries now run inside database-enforced read-only transactions with timeouts, the SQL guard lexes comments and quotes before checking, SQLite works without native builds via `node:sqlite`, and `--demo` opens a bundled sample store. Requires Node.js 22.13+.
