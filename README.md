# ChatDB

**Let Claude, Cursor or any AI agent explore your SQL database, safely.** ChatDB is a read-only MCP server, CLI and TypeScript SDK for PostgreSQL, MySQL and SQLite.

[![npm](https://img.shields.io/npm/v/@tiveor/chatdb)](https://www.npmjs.com/package/@tiveor/chatdb)
[![CI](https://github.com/tiveor/chatdb/actions/workflows/ci.yml/badge.svg)](https://github.com/tiveor/chatdb/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![ChatDB Demo](demo.gif)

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

**Known limits:** a read-only transaction can't stop every server-side function, and SQLite has no statement timeout. ChatDB is not an access-control layer. **Connect with a least-privilege, read-only database role**; ChatDB is the second line of defense, not the first. Found a bypass? See [SECURITY.md](SECURITY.md).

## Requirements

Node.js 22.16+. Drivers for PostgreSQL and MySQL are included. SQLite uses Node's built-in `node:sqlite`, or `better-sqlite3` if you have it installed.

---

## Use as npm Package

Add ChatDB to your existing project when you want natural-language questions answered by an LLM. Install from npm, set two env vars, and you're chatting with your database:

```bash
# In your project
npm install @tiveor/chatdb
```

```env
# .env
DATABASE_URL=postgresql://user:pass@localhost:5432/mydb
OPENAI_API_KEY=sk-...
```

```typescript
// app.ts
import { ChatDB } from '@tiveor/chatdb'

const db = new ChatDB({
  database: process.env.DATABASE_URL,
  llm: { apiKey: process.env.OPENAI_API_KEY }
})

// One-off question
const result = await db.query('top 10 customers by revenue')
console.log(result.sql)         // SELECT name, SUM(amount) AS total ...
console.log(result.explanation) // "Top 10 customers ranked by total revenue"
console.log(result.rows)       // [{ name: "Acme", total: 50000 }, ...]
console.log(result.chartType)  // "bar"

// Conversational — keeps context between questions
await db.ask('how many orders last month?')
await db.ask('and this month?')        // understands "this month" from context
await db.ask('show me the trend')      // references both previous answers

await db.close()
```

Works with **PostgreSQL**, **MySQL**, and **SQLite**. Supports **OpenAI**, **Anthropic**, and any **OpenAI-compatible** API (Ollama, LM Studio, vLLM). Auto-detects everything from your connection string and API key.

Also available as a CLI:

```bash
npx @tiveor/chatdb --demo -k sk-...
npx @tiveor/chatdb -d postgresql://localhost/mydb -k sk-...
chatdb> how many users signed up this week?
```

Full package docs: [`@tiveor/chatdb` on npm](https://www.npmjs.com/package/@tiveor/chatdb)

---

## How It Works (Web App)

```
You: "How many orders were placed last month?"
        |
        v
  [Hono API Server]
        |
        v
  [@tiveor/chatdb SDK]
   Schema (cached) + question → LLM → SQL + chart type
   SQL Guard ← blocks anything that isn't SELECT
   Database → executes query
        |
        v
  Table + Chart + Explanation
```

1. You type a question in plain language
2. The server delegates to `@tiveor/chatdb` which handles schema introspection, LLM prompting, SQL validation, and query execution
3. The LLM generates a `SELECT` query + picks a chart type
4. The SQL guard validates the query is read-only (blocks INSERT, DELETE, DROP, etc.)
5. The query runs against your database with a 10s timeout and 1000 row limit
6. You see the explanation, an auto-generated chart, and a data table

## Features

- **Natural language queries** — ask in any language, get SQL back
- **Auto-visualization** — bar, line, pie charts, big number stats, or tables based on data shape
- **Schema-aware** — switch between database schemas on the fly
- **Read-only safety** — SQL guard blocks all mutations, enforces LIMIT, 10s timeout
- **Conversational context** — follow-up questions work ("and what about February?")
- **Context management** — auto-trims history and schema to fit model context window
- **Export** — download results as CSV or JSON
- **Debug panel** — live logs showing model info, token usage, generated SQL, timing
- **Works with any OpenAI-compatible API** — LM Studio, Ollama, vLLM, text-generation-webui, etc.

## Tech Stack

| Layer | Tech |
|-------|------|
| Frontend | React 19, Vite 7, Tailwind CSS 4, Recharts |
| Backend | Hono (Node adapter), powered by [`@tiveor/chatdb`](https://www.npmjs.com/package/@tiveor/chatdb) |
| Database | PostgreSQL, MySQL, SQLite (via `pg`, `mysql2`, and `node:sqlite` or `better-sqlite3`) |
| AI | OpenAI, Anthropic, or any OpenAI-compatible API (Ollama, LM Studio, vLLM) |
| npm Package | [`@tiveor/chatdb`](https://www.npmjs.com/package/@tiveor/chatdb) — PostgreSQL and MySQL drivers included, ESM + CJS |
| Monorepo | pnpm workspaces |

## Project Structure

```
chatdb/
├── package.json              # Root workspace
├── pnpm-workspace.yaml
├── .env                      # Your config (not committed)
├── .env.example
│
├── server/                        # Thin HTTP wrapper around @tiveor/chatdb
│   └── src/
│       ├── index.ts           # Hono server, CORS, ChatDB instance
│       ├── routes/
│       │   ├── chat.ts        # POST /api/chat → chatdb.query()
│       │   └── schema.ts      # GET /api/schema/* → chatdb.listSchemas/listTables/getSchema
│       └── types.ts
│
├── client/
│   └── src/
│       ├── App.tsx            # Main layout, schema selector
│       ├── components/
│       │   ├── ChatWindow.tsx     # Message container
│       │   ├── MessageBubble.tsx  # User/AI message with data display
│       │   ├── ChatInput.tsx      # Input with send
│       │   ├── DataTable.tsx      # Query results table
│       │   ├── ChartRenderer.tsx  # Auto bar/line/pie/number chart
│       │   ├── ExportButton.tsx   # CSV/JSON export
│       │   └── LogPanel.tsx       # Debug side panel
│       ├── hooks/
│       │   └── useChat.ts        # Chat state management
│       ├── services/
│       │   └── api.ts            # API client
│       └── types.ts
│
├── packages/
│   └── chatdb-sdk/              # @tiveor/chatdb npm package
│       ├── package.json
│       ├── tsup.config.ts       # Dual ESM + CJS build
│       └── src/
│           ├── chatdb.ts        # Main orchestrator
│           ├── llm/             # OpenAI, Anthropic, OpenAI-compatible providers
│           ├── db/              # PostgreSQL, MySQL, SQLite adapters
│           ├── prompt/          # Dialect-aware SQL prompt builder
│           ├── guard/           # SQL lexer, validation + LIMIT enforcement
│           ├── mcp/             # Read-only MCP server (chatdb mcp)
│           ├── demo/            # Seeded demo store (Brewline Coffee Co.)
│           ├── cli/             # Interactive REPL + single query mode
│           └── __tests__/       # Unit and integration tests
```

## Quick Start

### Prerequisites

- **Node.js** >= 22.16
- **pnpm** >= 8 (`npm install -g pnpm`)
- **PostgreSQL database** — Supabase, Neon, local, any Postgres
- **Local LLM server** with OpenAI-compatible API — see [LLM Setup](#llm-setup)

### 1. Clone and install

```bash
git clone https://github.com/tiveor/chatdb.git
cd chatdb
pnpm install
```

### 2. Configure environment

```bash
cp .env.example .env
```

Edit `.env`:

```env
# Your Postgres connection string
DATABASE_URL=postgresql://postgres:password@db.your-project.supabase.co:5432/postgres

# Your LLM server endpoint
OLLAMA_URL=http://localhost:1234
```

### 3. Start development

```bash
pnpm dev
```

This starts both:
- **Client** at `http://localhost:5173`
- **Server** at `http://localhost:3001`

Open `http://localhost:5173` and start chatting with your database.

## LLM Setup

ChatDB works with any server that exposes an OpenAI-compatible `/v1/chat/completions` endpoint. Here are some options:

### LM Studio (recommended for beginners)

1. Download [LM Studio](https://lmstudio.ai/)
2. Download a model (recommended: `qwen2.5-coder-7b` or `deepseek-coder-v2`)
3. Go to **Local Server** tab, start the server
4. Set `OLLAMA_URL=http://localhost:1234` in your `.env`

> **Tip:** Load the model with at least 4096 context length for best results. Smaller context = more aggressive schema/history trimming.

### Ollama

```bash
# Install Ollama
curl -fsSL https://ollama.com/install.sh | sh

# Pull a model
ollama pull llama3

# Ollama runs on port 11434 by default
```

Set `OLLAMA_URL=http://localhost:11434` in your `.env`.

### vLLM

```bash
vllm serve Qwen/Qwen2.5-Coder-7B-Instruct --port 8000
```

Set `OLLAMA_URL=http://localhost:8000` in your `.env`.

### Remote LLM on another machine

If your LLM runs on a different machine (e.g., a GPU server):

```env
OLLAMA_URL=http://192.168.0.21:1234
```

## API Reference

### `POST /api/chat`

Send a natural language message, get SQL results back.

**Request:**
```json
{
  "message": "How many users signed up this month?",
  "schemaName": "public",
  "history": [
    { "role": "user", "content": "previous question" },
    { "role": "assistant", "content": "previous answer", "data": { "sql": "..." } }
  ]
}
```

**Response:**
```json
{
  "text": "There were 142 new signups this month.",
  "data": {
    "sql": "SELECT COUNT(*) AS signups FROM users WHERE created_at >= date_trunc('month', CURRENT_DATE) LIMIT 1000",
    "explanation": "There were 142 new signups this month.",
    "chartType": "number",
    "columns": ["signups"],
    "rows": [{ "signups": 142 }],
    "rowCount": 1
  },
  "logs": [
    "Schema: public",
    "Schema text: 1234 chars",
    "Model: qwen2.5-coder-7b-instruct",
    "Duration: 2340ms"
  ]
}
```

### `GET /api/schema/list`

Returns all available database schemas.

### `GET /api/schema/tables?name=public`

Returns table names for a given schema.

### `GET /api/schema?name=public`

Returns the full schema text (used internally for LLM context).

### `POST /api/schema/refresh`

Clears the schema cache (5 min TTL by default).

### `GET /api/health`

Health check endpoint.

## Web App Security

The full model for the SDK and MCP server is in [Security model](#security-model). For the web app:

- **SQL Guard** validates every query before execution:
  - Only `SELECT` and `WITH` (CTEs) are allowed
  - Blocks: `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `TRUNCATE`, `CREATE`, `GRANT`, `REVOKE`, `EXEC`, `COPY`
  - Blocks multiple statements (`;`)
- Queries run in database-enforced read-only transactions
- **LIMIT 1000** is enforced on every query (added if missing)
- **10 second timeout** per query
- **Connection pooling** with max 5 connections
- **CORS** restricted to the frontend origin
- Database credentials stay server-side only

> **Recommendation:** Use a read-only database user/role for extra safety:
> ```sql
> CREATE ROLE chatdb_reader WITH LOGIN PASSWORD 'your-password';
> GRANT USAGE ON SCHEMA public TO chatdb_reader;
> GRANT SELECT ON ALL TABLES IN SCHEMA public TO chatdb_reader;
> ```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `OLLAMA_URL` | No | `http://localhost:11434` | OpenAI-compatible API endpoint |
| `OLLAMA_MODEL` | No | Auto-detected | Force a specific model name |
| `PORT` | No | `3001` | Server port |

## Scripts

```bash
# Run both client and server in dev mode
pnpm dev

# Run only the server
pnpm dev:server

# Run only the client
pnpm dev:client

# Build the client for production
pnpm --filter client build
```

## Troubleshooting

### "database 'xxx' does not exist"
Your `DATABASE_URL` is wrong or not set. Make sure the `.env` file is in the project root (not inside `server/` or `client/`).

### "AI server error (400): response_format.type must be 'json_schema' or 'text'"
Your LLM server doesn't support structured output. Make sure you're using a recent version of LM Studio, Ollama, or vLLM.

### "context overflow" on every message
Your model is loaded with a very small context window. In LM Studio, increase the context length to at least 4096 tokens in the model settings. ChatDB auto-detects the context length and trims schema/history to fit.

### Queries go to the wrong schema
Make sure you select the correct schema from the dropdown in the header. The schema name is passed both to the AI prompt and to `SET search_path` before query execution.

### Charts don't render
Charts only render when the AI returns a `chartType` other than `table` and the data has at least one numeric column. Ask questions that produce numeric results (counts, sums, averages).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

MIT - Alvaro Orellana
