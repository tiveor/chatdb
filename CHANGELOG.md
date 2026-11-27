# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `chatdb mcp`: read-only MCP server for Claude Code, Claude Desktop, Cursor and VS Code, with `list_schemas`, `list_tables`, `describe_table` and `run_sql` tools, a schema resource and an `explore-database` prompt.
- `--demo`: built-in, deterministic demo store (Brewline Coffee Co.) for the MCP server and CLI.
- `describeTable()` and `estimateRowCounts()` on every database adapter.
- SQLite works without native builds through Node's `node:sqlite`.
- CI on Node 22/24 with Postgres and MySQL integration tests, Changesets releases with npm provenance, contributor docs.

### Changed

- Queries run in database-enforced read-only transactions with statement timeouts. PostgreSQL uses the extended query protocol, so multi-statement strings are refused. MySQL and MariaDB use a read-only session and transaction, which also blocks DDL. SQLite files are opened read-only, and statements that return no rows (`VACUUM INTO`, `ATTACH`, `PRAGMA` assignments) are refused.
- The SQL guard lexes comments (including nested PostgreSQL and MySQL `#` and `/*! */` comments), strings (including `E''` and dollar quotes) and identifiers under every relevant dialect reading, rejects if any reading looks unsafe, and blocks locking clauses, `SELECT ... INTO` and side-effect functions. It re-checks the SQL after `LIMIT` is applied.
- `ensureLimit` only honors a top-level trailing `LIMIT` and lowers limits above `maxRows`.
- `pg` and `mysql2` are now regular dependencies.
- Requires Node.js 22.16+.

## [0.1.0] - 2026-02-11

Initial release.

### Added

- Natural-language to SQL via `@tiveor/chatdb` SDK.
- One-off `query()` and conversational `ask()` APIs with multi-turn context.
- Database support for **PostgreSQL**, **MySQL**, and **SQLite** with auto-detection from the connection string.
- LLM support for **OpenAI**, **Anthropic**, and any **OpenAI-compatible** endpoint (Ollama, LM Studio, vLLM).
- SQL Guard that blocks anything other than `SELECT` statements.
- Schema introspection with caching.
- Chart-type suggestion in query results (`bar`, `line`, `pie`, etc.).
- CLI: `npx @tiveor/chatdb -d <url> -k <key>` for interactive use.
- Web app (Hono API + React client) demoing the SDK end-to-end.
- MIT license and public repository.

[Unreleased]: https://github.com/tiveor/chatdb/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/tiveor/chatdb/releases/tag/v0.1.0
