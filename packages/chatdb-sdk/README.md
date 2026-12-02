# chatdb

**Let Claude, Cursor or any AI agent explore your SQL database, safely.** A read-only MCP server, CLI and TypeScript SDK for PostgreSQL, MySQL and SQLite.

## Try it in 10 seconds

No database or API key needed. This runs against a built-in demo coffee store:

```bash
claude mcp add chatdb -- npx -y @tiveor/chatdb mcp --demo
```

Then ask Claude: *"Why did revenue drop in March 2026?"*

The demo is Brewline Coffee Co., a synthetic store with categories, products, customers, orders, order items, reviews, refunds and web events. It has a few stories hidden in the data. Other questions to try: *"What happened after the Cold Brew Kit launch?"* or *"Which acquisition channel retains customers worst?"*

## Connect your database

Pass any connection string. **Use a read-only database user** (see [Security](#security-model)).

```bash
claude mcp add chatdb -e DATABASE_URL="postgresql://readonly:pass@host:5432/app" -- npx -y @tiveor/chatdb mcp
```

<details>
<summary><b>Claude Desktop</b>: <code>claude_desktop_config.json</code></summary>

```json
{
  "mcpServers": {
    "chatdb": {
      "command": "npx",
      "args": ["-y", "@tiveor/chatdb", "mcp", "--db", "postgresql://readonly:pass@host:5432/app"]
    }
  }
}
```
</details>

<details>
<summary><b>Cursor</b>: <code>.cursor/mcp.json</code></summary>

```json
{
  "mcpServers": {
    "chatdb": {
      "command": "npx",
      "args": ["-y", "@tiveor/chatdb", "mcp", "--db", "./data/app.sqlite"]
    }
  }
}
```
</details>

<details>
<summary><b>VS Code</b>: <code>.vscode/mcp.json</code></summary>

```json
{
  "servers": {
    "chatdb": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@tiveor/chatdb", "mcp", "--db", "mysql://readonly:pass@localhost:3306/shop"]
    }
  }
}
```
</details>

Options: `-d, --db <url>` (also `--database <url>`), `--demo`, `-s, --schema <name>`, `--max-rows <n>` (default 500), `--timeout <ms>` (default 10000). Without `--db`, `CHATDB_DATABASE_URL` or `DATABASE_URL` is used. Run `npx -y @tiveor/chatdb mcp --help` for the full list.

Connection strings: `postgresql://` or `postgres://`, `mysql://` (MySQL and MariaDB), or a SQLite file path (`./app.sqlite`, `.db`, `.sqlite3`, `sqlite://`).

### What the agent gets

| Tool | What it does |
|---|---|
| `list_schemas` | Schemas (Postgres), databases (MySQL) or `main` (SQLite) |
| `list_tables` | Tables with approximate row counts |
| `describe_table` | Columns, types, primary and foreign keys, 3 sample rows |
| `run_sql` | One read-only `SELECT`/`WITH`, returned as a compact table |

There is also a `chatdb://schema/{schema}` resource and an `explore-database` prompt that maps the database and suggests the questions worth asking.

No LLM key is needed: your agent writes the SQL, and ChatDB makes sure it can only read.

## Security model

ChatDB assumes the SQL it receives might be hostile and applies two independent layers.

**1. The guard.** Before anything reaches the database, the statement is lexed and rejected unless it is a single `SELECT` or `WITH`.

- Comments (including nested PostgreSQL comments and MySQL `#` and `/*! */` comments), strings (including PostgreSQL `E''` strings and dollar quotes) and identifiers are lexed under every relevant dialect reading. If any reading looks unsafe, the query is rejected.
- Locking clauses (`FOR UPDATE`), `SELECT ... INTO` and side-effect functions (`pg_terminate_backend`, `pg_sleep`, `lo_import`, `dblink`, `SLEEP`, `LOAD_FILE`, and others) are blocked.
- The SQL is checked again after the row `LIMIT` is applied.

**2. The database itself.** Each adapter enforces read-only execution on its own, whatever the guard let through.

- **PostgreSQL** uses the extended query protocol, so a string containing several statements is refused. Queries run inside `BEGIN READ ONLY` with `statement_timeout` and are always rolled back.
- **MySQL and MariaDB** use `SET SESSION TRANSACTION READ ONLY` plus a read-only transaction, which also blocks DDL. The timeout is `max_execution_time`, or `max_statement_time` on MariaDB.
- **SQLite** files are opened read-only. Statements that return no rows (`VACUUM INTO`, `ATTACH`, `PRAGMA` assignments) are refused.

Results are capped by rows and bytes, so one wide table can't flood the model's context.

**Known limits:** a read-only transaction can't stop every server-side function, and SQLite has no statement timeout. ChatDB is not an access-control layer. **Connect with a least-privilege, read-only database role**; ChatDB is the second line of defense, not the first. Found a bypass? See [SECURITY.md](https://github.com/tiveor/chatdb/blob/main/SECURITY.md).

## SDK: chat with your database

The SDK turns plain English questions into SQL with the LLM of your choice (OpenAI, Anthropic or any OpenAI-compatible server) and returns structured results.

```typescript
import { ChatDB } from '@tiveor/chatdb'

const db = new ChatDB({
  database: 'postgresql://localhost/mydb',
  llm: { apiKey: process.env.OPENAI_API_KEY }
})

const result = await db.query('how many users signed up this month?')
console.log(result.sql)         // SELECT COUNT(*) FROM users WHERE created_at >= ...
console.log(result.explanation) // "Count of users who signed up in the current month"
console.log(result.rows)       // [{ count: 142 }]
```

## Install

```bash
npm install @tiveor/chatdb
```

Requires Node.js 22.16+. The PostgreSQL and MySQL drivers are included. SQLite uses Node's built-in `node:sqlite`, or `better-sqlite3` if you have it installed.

## Quick Start

### Two environment variables

```bash
export DATABASE_URL=postgresql://user:pass@localhost:5432/mydb
export OPENAI_API_KEY=sk-...
```

```typescript
import { ChatDB } from '@tiveor/chatdb'

const db = new ChatDB({
  database: process.env.DATABASE_URL,
  llm: { apiKey: process.env.OPENAI_API_KEY }
})

const result = await db.query('top 10 customers by revenue')
// result.sql         → the generated SQL
// result.explanation → human-readable explanation
// result.chartType   → "bar" | "line" | "pie" | "table" | "number"
// result.columns     → ["name", "total_revenue"]
// result.rows        → [{ name: "Acme", total_revenue: 50000 }, ...]
// result.rowCount    → 10

await db.close()
```

### With different providers

```typescript
// OpenAI
const db = new ChatDB({
  database: 'postgresql://localhost/mydb',
  llm: { apiKey: 'sk-...' }  // auto-detects OpenAI from sk- prefix
})

// Anthropic
const db = new ChatDB({
  database: 'mysql://root:pass@localhost/shop',
  llm: { apiKey: 'sk-ant-...' }  // auto-detects Anthropic from sk-ant- prefix
})

// Local LLM (Ollama, LM Studio, vLLM)
const db = new ChatDB({
  database: './data.sqlite',
  llm: { url: 'http://localhost:11434' }  // auto-detects OpenAI-compatible
})

// Explicit configuration
const db = new ChatDB({
  database: {
    url: 'postgresql://localhost/mydb',
    dialect: 'postgresql',
    poolSize: 10,
  },
  llm: {
    provider: 'openai',
    apiKey: 'sk-...',
    model: 'gpt-4o',
    temperature: 0.1,
  },
  maxRows: 500,
  schema: 'analytics',
  debug: true,
})
```

## Stateful Conversations

Use `ask()` to maintain conversation context across questions:

```typescript
const db = new ChatDB({
  database: process.env.DATABASE_URL,
  llm: { apiKey: process.env.OPENAI_API_KEY }
})

await db.ask('how many orders were placed in January?')
await db.ask('and in February?')       // understands context
await db.ask('which month had more?')  // references both results

db.clearHistory()  // reset conversation
```

## CLI

Chat with your database from the terminal:

```bash
# Try it on the built-in demo store
npx @tiveor/chatdb --demo -k sk-...

# Interactive REPL
npx @tiveor/chatdb -d postgresql://localhost/mydb -k sk-...

# Single query
npx @tiveor/chatdb -d ./data.sqlite -l http://localhost:11434 -q "top 5 products" --json
```

### REPL commands

```
chatdb> how many users are there?

SQL: SELECT COUNT(*) FROM users
Count of all users in the database.

  count
  -----
  1,847

chatdb> .tables          # list tables
chatdb> .schema          # show database schema
chatdb> .clear           # clear conversation history
chatdb> .exit            # exit
```

### Environment variables

| Variable | Fallback | Description |
|---|---|---|
| `CHATDB_DATABASE_URL` | `DATABASE_URL` | Connection string |
| `CHATDB_LLM_API_KEY` | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | API key |
| `CHATDB_LLM_URL` | `OLLAMA_URL` | LLM endpoint (local) |
| `CHATDB_LLM_MODEL` | `OLLAMA_MODEL` | Model name |

## API Reference

### `new ChatDB(config)`

| Option | Type | Default | Description |
|---|---|---|---|
| `database` | `string \| DatabaseConfig` | required | Connection string or config object |
| `llm` | `string \| LLMProviderConfig` | required | API key, URL, or config object |
| `schema` | `string` | auto | Default schema name |
| `maxRows` | `number` | `1000` | Max rows per query (LIMIT enforced) |
| `queryTimeout` | `number` | `10000` | Query timeout in ms |
| `schemaCacheTTL` | `number` | `300000` | Schema cache TTL in ms (5 min) |
| `allowWrites` | `boolean` | `false` | Allow INSERT/UPDATE/DELETE |
| `debug` | `boolean` | `false` | Include debug info in results |

### `db.query(question, options?)`

Stateless query. Returns `ChatDBResult`:

```typescript
interface ChatDBResult {
  sql: string
  explanation: string
  chartType: 'bar' | 'line' | 'pie' | 'table' | 'number'
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
  debug?: DebugInfo  // when debug: true
}
```

Options:
- `schema` — override the default schema for this query
- `history` — pass conversation history for context

### `db.ask(question)`

Stateful query. Same return type as `query()`, but maintains internal conversation history.

### `db.clearHistory()`

Reset the conversation history.

### `db.refreshSchema()`

Clear the cached database schema. Next query will fetch fresh schema.

### `db.listSchemas()`

Returns `string[]` of available schemas/databases.

### `db.listTables(schema?)`

Returns `string[]` of tables in the given schema.

### `db.getSchema(schema?)`

Returns the schema as compact text: `users(id bigint, name varchar)`.

### `db.close()`

Close all database connections.

## Database Auto-Detection

The dialect is detected from the connection string:

| Prefix | Dialect |
|---|---|
| `postgresql://`, `postgres://` | PostgreSQL |
| `mysql://` | MySQL (and MariaDB) |
| `*.sqlite`, `*.sqlite3`, `*.db`, `sqlite://`, `./path`, `/path` | SQLite |

## LLM Auto-Detection

The provider is detected from the configuration:

| Input | Provider |
|---|---|
| API key starting with `sk-ant-` | Anthropic |
| API key starting with `sk-` | OpenAI |
| URL string | OpenAI-compatible (Ollama, LM Studio, vLLM) |

## Safety

By default, chatdb only runs a single `SELECT` or `WITH` statement. Anything else is rejected before it reaches your database, and queries execute inside database-enforced read-only transactions with a timeout. See the [Security model](#security-model) above for the details and known limits.

- `LIMIT` is applied automatically, and a limit above `maxRows` is lowered
- Set `allowWrites: true` to disable the read-only enforcement and allow write operations

## Contributing

See [CONTRIBUTING.md](https://github.com/tiveor/chatdb/blob/main/CONTRIBUTING.md). Security issues: [SECURITY.md](https://github.com/tiveor/chatdb/blob/main/SECURITY.md).

## License

MIT
