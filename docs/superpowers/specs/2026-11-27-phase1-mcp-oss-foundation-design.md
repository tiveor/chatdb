# Phase 1 — MCP server + open-source foundation

Status: approved design, 2026-11-27
Release target: `@tiveor/chatdb@0.2.0`
Follow-up: Phase 2 (iterative agent, suggested questions, dashboards, insights, Docker image) gets its own spec.

## Goal

Make ChatDB the easiest way to let an AI agent safely explore a SQL database, and make the repo look and work like a maintained open-source project.

The headline experience is one line:

```bash
claude mcp add chatdb -- npx -y @tiveor/chatdb mcp --demo
```

Success criteria:

1. That command works on a clean machine with Node ≥ 22.13 and nothing else installed. Claude Code can then answer "why did revenue drop in March?" against the demo database.
2. The same works with `--db postgresql://…`, `--db mysql://…` and `--db ./file.sqlite`.
3. No SQL sent through any ChatDB entry point (MCP, CLI, SDK, web app) can modify data unless the SDK user explicitly sets `allowWrites: true`.
4. CI is green on every PR. Releases are published from CI with npm provenance.

## 1. MCP server

### Entry point

- CLI subcommand: `chatdb mcp [--db <url> | --demo] [--schema <name>] [--max-rows 500] [--timeout 10000]`.
- `--db` falls back to `DATABASE_URL`. If neither `--db` nor `--demo` is given, the command exits with a clear error on stderr.
- Transport: stdio. Nothing but MCP protocol messages may be written to stdout. Logs and warnings go to stderr.
- The code lives in `packages/chatdb-sdk/src/mcp/`. It is bundled as its own tsup entry (`dist/mcp/index.js`, exported as `@tiveor/chatdb/mcp` for programmatic use), and the CLI loads it with a dynamic `import()`. tsup keeps `dependencies` external, so the MCP SDK is only loaded at runtime by the `mcp` subcommand. The library entry (`dist/index.js`) never imports `@modelcontextprotocol/sdk`.
- New dependencies: `@modelcontextprotocol/sdk` and `zod`.

### Tools

Every tool has `annotations: { readOnlyHint: true, openWorldHint: false }`.

| Tool | Input | Output |
|---|---|---|
| `list_schemas` | — | Schema/database names. The default is marked. |
| `list_tables` | `schema?` | Table names. Row-count estimates are included where they are cheap: `pg_class.reltuples` on Postgres, `information_schema.tables.table_rows` on MySQL. SQLite has no estimate. |
| `describe_table` | `table`, `schema?` | Columns (name, type, nullable, default), primary key, foreign keys (column → table.column), and 3 sample rows that go through the same output cap as `run_sql`. |
| `run_sql` | `sql`, `schema?` | Results as a markdown table: `columns`, the rows, then a footer `N rows · truncated: yes/no · 123 ms`. |

Output caps for `run_sql`:
- Rows are capped at `--max-rows`. `ensureLimit` adds a LIMIT to the SQL, so the database also stops early.
- Each cell is truncated to 200 characters, with `…` appended.
- The whole response is capped at about 40 KB of text. Rows past the cap are dropped and the footer says so.

Errors (guard rejections, database errors, timeouts) come back as MCP tool errors (`isError: true`). The message tells the model how to fix the query, for example "Only a single SELECT/WITH statement is allowed".

### Resources and prompts

- Resource template `chatdb://schema/{schema}` returns the compact schema text, from `getSchemaText`.
- Prompt `explore-database` takes no arguments. It tells the model to list the tables, describe the important ones, infer the business domain, and propose 8 high-value questions with the SQL to answer each.

### New adapter method

`DatabaseAdapter.describeTable(table: string, schema?: string): Promise<TableDescription>`, implemented for all three dialects:
- Postgres and MySQL use `information_schema` (columns, `table_constraints`, `key_column_usage`, and for Postgres also `constraint_column_usage`).
- SQLite uses `pragma_table_info` and `pragma_foreign_key_list`.

The table name is checked against `listTables()` before being used in any identifier position, so it never reaches SQL as raw interpolated input.

## 2. Read-only safety (all entry points)

ChatDB treats this as two layers. The database-enforced layer is the real barrier. The text guard is a fast first check that also produces good error messages.

### Layer 1: hardened text guard (`guard/sql-guard.ts`)

- Before checking keywords, strip `--` line comments, `/* */` block comments, single-quoted strings (including the `''` escape), double-quoted identifiers, and Postgres dollar-quoted strings (`$$…$$`, `$tag$…$tag$`).
- Same rules as today: the statement must start with `SELECT` or `WITH`, only one statement is allowed, and a trailing `;` is allowed.
- Additionally blocked keywords and phrases: `INTO` (covers `SELECT … INTO new_table`, `INTO OUTFILE` and `INTO DUMPFILE`), `MERGE`, `FOR UPDATE`, `FOR SHARE`, `FOR NO KEY UPDATE`, `FOR KEY SHARE`, and `LOCK IN SHARE MODE`. Keywords that can only start a statement (`CALL`, `VACUUM`, `ATTACH`, `PRAGMA`, `LOAD`, `REPLACE INTO`, `HANDLER`) are already rejected by the "must start with SELECT/WITH" and "single statement" rules. They are not added as bare words, because names like `REPLACE(…)` or a `load` column would be rejected by mistake.
- MySQL executable comments (`/*! … */`) are not stripped. The guard checks their contents, because MySQL runs them. When the SQL is rewritten, optimizer hints (`/*+ … */`) are kept as they are. MySQL backslash escapes inside strings apply only when the dialect is `mysql`. Dollar quoting applies to every dialect except `mysql` and `sqlite`.
- Blocked functions (case-insensitive, matched as `name\s*\(`): `pg_terminate_backend`, `pg_cancel_backend`, `pg_sleep*`, `pg_reload_conf`, `pg_rotate_logfile`, `pg_read_file`, `pg_read_binary_file`, `pg_ls_dir`, `pg_stat_file`, `lo_import`, `lo_export`, `lo_*`, `dblink*`, `set_config`, `pg_advisory*`, `pg_notify`, `nextval`, `setval`, `sleep`, `benchmark`, `load_file`, `get_lock`, `release_lock`, `release_all_locks`, `load_extension`, `readfile`, `writefile`.
- `ensureLimit` checks for a trailing `LIMIT n [OFFSET m]` on the stripped text, so a `LIMIT` inside a string, a comment or a subquery doesn't count. If there is none, it appends `LIMIT n`. In Postgres, MySQL and SQLite a trailing LIMIT applies to the whole `UNION` and keeps `ORDER BY` working. An existing LIMIT larger than `maxRows` is lowered to `maxRows`.

### Layer 2: database-enforced read-only

`execute(sql, schema, { readOnly = true, timeoutMs })` on every adapter:

- **Postgres:** on one pooled client, run `BEGIN READ ONLY`, then `SET LOCAL statement_timeout = <ms>`, then `SET LOCAL search_path = …`, then the query, then always `ROLLBACK`.
- **MySQL:** on one pooled connection, run `SET SESSION max_execution_time = <ms>`, then `START TRANSACTION READ ONLY`, then the query (with `USE`/schema handling as today), then always `ROLLBACK`.
- **SQLite:** the connection is opened with the driver's read-only flag. It already is today; this is kept and covered by tests.

`ChatDB` passes `readOnly: !config.allowWrites`. `rawQuery`, which is internal and only used for introspection, keeps its current behavior.

Known limit, stated in the README: a read-only transaction does not stop every side-effecting function (for example `pg_terminate_backend`). The function denylist covers known cases. The documented recommendation is to connect with a read-only database role.

## 3. Drivers that work with `npx`

Problem: `npx @tiveor/chatdb mcp` does not install optional peer dependencies, so every database driver is missing.

- `pg` and `mysql2` move from optional `peerDependencies` to `dependencies`. Both are pure JS, with no native build step.
- SQLite uses `better-sqlite3` if it is installed (it stays an optional peer dependency). Otherwise it falls back to Node's built-in `node:sqlite` (`DatabaseSync`, opened with `{ readOnly: true }`). That needs Node ≥ 22.13, which loads it without a flag. The fallback is wrapped behind the same internal interface as `better-sqlite3`: `prepare(sql).all(...params)` and column names.
- `engines.node` becomes `>=22.13`. Node 20 reached end of life in April 2026.
- The experimental-module warning from `node:sqlite` goes to stderr, which is safe for stdio MCP.

## 4. Demo database

- `--demo`, for both `mcp` and the CLI REPL, opens a fictional store called "Brewline Coffee Co." It is generated on first use into `~/.cache/chatdb/demo-v1.sqlite` (or `$XDG_CACHE_HOME/chatdb/`). It is written to a temporary file and renamed into place, then opened read-only.
- The generator is `src/demo/generate.ts`. It uses a seeded PRNG (mulberry32), so the output is the same on every machine. Target: under 1 s and under 3 MB.
- Tables: `customers`, `products`, `categories`, `orders`, `order_items`, `reviews`, `refunds`, `web_events`. The data covers 2 years ending on a fixed date, 2026-10-31, so answers stay stable.
- Patterns built into the data, so exploration finds real stories:
  - Q4 holiday peaks.
  - A product launch in 2025-09 ("Cold Brew Kit").
  - A revenue drop in 2026-03, caused by a shipping outage in one region, with refunds spiking at the same time.
  - Slowly rising churn among customers acquired through one paid channel.
  - A few customers who drive a large share of revenue.
- Unit tests check that two generations give byte-identical table contents, that the file is under 3 MB, and that each planned pattern shows up in the data (the March dip, the refund spike, no Cold Brew sales before launch, the Q4 peak, and lower retention for one channel).

## 5. CLI changes

- New subcommand `mcp`. The existing flags keep working. `chatdb --demo` opens the REPL on the demo database, which still needs an LLM key.
- The version string is read from `package.json` at build time through a tsup `define`, so `v0.1.0` is no longer hard-coded in two places.
- `--help` documents `mcp` and `--demo`.

## 6. Repo hygiene and release

- Stop tracking `packages/chatdb-sdk/coverage/` and add `coverage/` to `.gitignore`.
- `.github/workflows/ci.yml`: pnpm install, typecheck, unit tests and build on Node 22 and 24. An `integration` job runs `postgres:16` and `mysql:8.4` service containers and runs the adapter read-only tests against them, which are skipped locally when `CHATDB_TEST_PG_URL` or `CHATDB_TEST_MYSQL_URL` is not set.
- `.github/workflows/release.yml`: Changesets. On a push to `main` it opens a "Version Packages" PR. When that merges, it publishes to npm through trusted publishing (OIDC, `--provenance`) and creates a GitHub release.
- `.changeset/` config, plus an initial changeset for 0.2.0.
- `CONTRIBUTING.md` (setup, tests, changesets, commit convention), `SECURITY.md` (report guard bypasses privately through GitHub Security Advisories), `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), `.github/ISSUE_TEMPLATE/` (bug, feature), `.github/pull_request_template.md`, and `.github/dependabot.yml` (weekly, npm and GitHub Actions).
- Root `package.json` scripts: `test`, `build`, `typecheck`. Each forwards to the workspaces.

## 7. Docs

- The root README is rewritten in this order:
  1. A one-sentence pitch.
  2. The MCP quickstart with `--demo`.
  3. Config snippets for Claude Code, Claude Desktop, Cursor and VS Code.
  4. "Point it at your database".
  5. The security model (both layers, known limits, use a read-only role).
  6. The CLI.
  7. The SDK.
  8. The web app.
  9. Contributing.
- The package README (`packages/chatdb-sdk/README.md`) leads with the same MCP quickstart.
- Demo media: a VHS tape (`docs/demo/cli.tape`) to record the CLI. The Claude Code GIF is recorded by hand, following `docs/demo/RECORDING.md`, because it needs a live session. The README points to `demo.gif` until the new GIF exists.
- `CHANGELOG.md` gets a 0.2.0 entry.

## Testing

- Guard: a table of known-bad SQL (each bypass listed in section 2, comment and string tricks, dollar quoting, multiple statements) and known-good SQL (CTEs, window functions, keywords inside string literals).
- Adapters: `describeTable` for all three dialects. For read-only, an `INSERT` inside the read-only `execute` must fail at the database level when the guard is bypassed by calling the adapter directly. For SQLite this runs locally. For Postgres and MySQL it runs in the CI integration job.
- `node:sqlite` fallback: the SQLite adapter tests run against both backends.
- MCP: the SDK's `InMemoryTransport` connects a `Client` to the server, which uses the demo database. Tests call each tool and check the output format, the truncation footer, and that the guard rejection comes back as `isError`.
- Demo: determinism, size, and pattern checks.
- The existing 256 tests keep passing.

## Out of scope

The web app UI, Docker images, a docs site, telemetry, auth and multi-user features, and an `ask` tool that uses ChatDB's own LLM pipeline (this can be added later as an opt-in).

## Manual steps for the maintainer

1. On npmjs.com, configure trusted publishing for `@tiveor/chatdb`: GitHub repo `tiveor/chatdb`, workflow `release.yml`.
2. Record the Claude Code demo GIF following `docs/demo/RECORDING.md`.
3. On GitHub, enable private vulnerability reporting (Settings → Security).
