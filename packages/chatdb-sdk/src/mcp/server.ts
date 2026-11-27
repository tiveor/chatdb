import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { quoteIdent } from "../db/base.js";
import type { DatabaseAdapter } from "../db/types.js";
import { ensureLimit, validateSQL } from "../guard/sql-guard.js";
import { VERSION } from "../version.js";
import { formatRows } from "./format.js";

export interface ChatDBMcpServerOptions {
  adapter: DatabaseAdapter;
  /** Default schema. Default: the adapter's default schema. */
  schema?: string;
  /** Max rows returned by run_sql. Default: 500 */
  maxRows?: number;
  /** Per-query timeout in milliseconds. Default: 10000 */
  timeoutMs?: number;
  /** Max bytes of a tool response. Default: 40000 */
  maxResponseBytes?: number;
}

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

const EXPLORE_PROMPT = `Explore the connected database and brief me on it.

1. Call list_tables, then describe_table on the 5-8 tables that look central (orders, users, events, payments, ...).
2. Infer the business domain and the main entities and how they relate.
3. Run a few cheap aggregate queries with run_sql (row counts, date ranges, top categories) to ground your summary in real numbers.
4. Propose 8 high-value questions this data can answer. For each, include the SQL you would run.

Keep queries aggregated and small; never pull thousands of raw rows.`;

export function createChatDBMcpServer(options: ChatDBMcpServerOptions): McpServer {
  const { adapter } = options;
  const defaultSchema = options.schema ?? adapter.defaultSchema;
  const maxRows = options.maxRows ?? 500;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxResponseBytes ?? 40_000;

  const server = new McpServer(
    { name: "chatdb", version: VERSION },
    {
      instructions:
        `Read-only access to a ${adapter.dialect} database (default schema: ${defaultSchema}). ` +
        `Start with list_tables and describe_table, then answer questions with run_sql. ` +
        `Every query runs in a read-only transaction with a ${timeoutMs} ms timeout and returns at most ${maxRows} rows. ` +
        `Prefer aggregates (COUNT, SUM, GROUP BY) over pulling raw rows.`,
    },
  );

  server.registerTool(
    "list_schemas",
    {
      title: "List schemas",
      description: "List the schemas (PostgreSQL), databases (MySQL) or 'main' (SQLite) that can be queried.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const schemas = await adapter.listSchemas();
        if (schemas.length === 0) return ok("(no schemas)");
        return ok(schemas.map((s) => `- ${s}${s === defaultSchema ? " (default)" : ""}`).join("\n"));
      } catch (err) {
        return fail(`Could not list schemas: ${message(err)}`);
      }
    },
  );

  server.registerTool(
    "list_tables",
    {
      title: "List tables",
      description: "List the tables in a schema, with approximate row counts where the database provides them cheaply.",
      inputSchema: { schema: z.string().optional().describe(`Schema name. Default: ${defaultSchema}`) },
      annotations: READ_ONLY,
    },
    async ({ schema }) => {
      const target = schema ?? defaultSchema;
      try {
        const [tables, estimates] = await Promise.all([
          adapter.listTables(target),
          adapter.estimateRowCounts(target).catch(() => ({}) as Record<string, number>),
        ]);
        if (tables.length === 0) return ok(`No tables found in schema "${target}".`);
        const lines = tables.map((t) =>
          estimates[t] !== undefined ? `- ${t} (~${estimates[t].toLocaleString("en-US")} rows)` : `- ${t}`,
        );
        return ok(`Tables in ${target}:\n${lines.join("\n")}`);
      } catch (err) {
        return fail(`Could not list tables: ${message(err)}`);
      }
    },
  );

  server.registerTool(
    "describe_table",
    {
      title: "Describe table",
      description: "Show a table's columns, types, primary key, foreign keys and 3 sample rows.",
      inputSchema: {
        table: z.string().describe("Table name"),
        schema: z.string().optional().describe(`Schema name. Default: ${defaultSchema}`),
      },
      annotations: READ_ONLY,
    },
    async ({ table, schema }) => {
      const target = schema ?? defaultSchema;
      try {
        const d = await adapter.describeTable(table, target);
        const fkByColumn = new Map(d.foreignKeys.map((fk) => [fk.column, fk]));
        const columnLines = d.columns.map((c) => {
          const parts = [`- ${c.name} ${c.type}`];
          if (!c.nullable) parts.push("NOT NULL");
          if (c.default !== null) parts.push(`DEFAULT ${c.default}`);
          if (d.primaryKey.includes(c.name)) parts.push("[PK]");
          const fk = fkByColumn.get(c.name);
          if (fk) parts.push(`→ ${fk.referencesTable}.${fk.referencesColumn}`);
          return parts.join(" ");
        });
        const sample = await adapter.execute(
          `SELECT * FROM ${quoteIdent(adapter.dialect, d.table)} LIMIT 3`,
          target,
          { readOnly: true, timeoutMs },
        );
        const sampleText = formatRows(sample.columns, sample.rows, { maxBytes: Math.floor(maxBytes / 2) }).text;
        return ok(
          [
            `Table ${d.schema}.${d.table}`,
            "",
            "Columns:",
            ...columnLines,
            "",
            `Primary key: ${d.primaryKey.length ? `(${d.primaryKey.join(", ")})` : "none"}`,
            "",
            "Sample rows:",
            sampleText,
          ].join("\n"),
        );
      } catch (err) {
        return fail(message(err));
      }
    },
  );

  server.registerTool(
    "run_sql",
    {
      title: "Run read-only SQL",
      description:
        `Run one read-only SELECT/WITH statement in ${adapter.dialect} syntax. ` +
        `Results are capped at ${maxRows} rows and returned as a markdown table.`,
      inputSchema: {
        sql: z.string().describe("A single SELECT or WITH statement"),
        schema: z.string().optional().describe(`Schema name. Default: ${defaultSchema}`),
      },
      annotations: READ_ONLY,
    },
    async ({ sql, schema }) => {
      const target = schema ?? defaultSchema;
      const check = validateSQL(sql, { dialect: adapter.dialect });
      if (!check.valid) {
        return fail(`Rejected: ${check.error} Only a single read-only SELECT or WITH statement is allowed.`);
      }
      // Ask for one extra row so we can tell the model that more rows exist.
      const limited = ensureLimit(sql, maxRows + 1, adapter.dialect);
      const started = Date.now();
      try {
        const result = await adapter.execute(limited, target, { readOnly: true, timeoutMs });
        const more = result.rows.length > maxRows;
        const rows = more ? result.rows.slice(0, maxRows) : result.rows;
        const formatted = formatRows(result.columns, rows, { maxBytes });
        const truncated = more || formatted.truncated;
        const footer = `${formatted.shownRows} row(s) shown · truncated: ${truncated ? "yes" : "no"} · ${Date.now() - started} ms`;
        const hint = truncated ? "\nMore rows exist. Aggregate, filter, or page with LIMIT/OFFSET." : "";
        return ok(`${formatted.text}\n\n${footer}${hint}`);
      } catch (err) {
        return fail(`Query failed: ${message(err)}`);
      }
    },
  );

  server.registerResource(
    "schema",
    new ResourceTemplate("chatdb://schema/{schema}", {
      list: async () => ({
        resources: (await adapter.listSchemas()).map((s) => ({
          uri: `chatdb://schema/${encodeURIComponent(s)}`,
          name: `Schema ${s}`,
          mimeType: "text/plain",
        })),
      }),
    }),
    {
      title: "Database schema",
      description: "Compact schema: one line per table with its columns and types.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const raw = variables.schema;
      const schemaName = decodeURIComponent(Array.isArray(raw) ? raw[0] : raw);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: await adapter.getSchemaText(schemaName) }] };
    },
  );

  server.registerPrompt(
    "explore-database",
    {
      title: "Explore this database",
      description: "Map the database, infer the business domain, and propose high-value questions with SQL.",
    },
    () => ({ messages: [{ role: "user", content: { type: "text", text: EXPLORE_PROMPT } }] }),
  );

  return server;
}
