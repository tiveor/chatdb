import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { quoteIdent } from "../db/base.js";
import type { DatabaseAdapter } from "../db/types.js";
import { prepareReadOnlySql } from "../guard/sql-guard.js";
import { VERSION } from "../version.js";
import { clipText, formatRows } from "./format.js";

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

/** Error messages can echo the query or a value from it (a 3 MB literal in a cast error). */
const MAX_ERROR_BYTES = 2048;
/** One describe_table column line; a column default can be an arbitrarily long expression. */
const MAX_COLUMN_LINE_CHARS = 500;

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): ToolResult => ({
  content: [{ type: "text", text: clipText(text, MAX_ERROR_BYTES, "…(error message truncated)") }],
  isError: true,
});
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
  const capped = (text: string) => clipText(text, maxBytes, "\n…(truncated: response exceeded its byte budget)");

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
        return ok(capped(schemas.map((s) => `- ${s}${s === defaultSchema ? " (default)" : ""}`).join("\n")));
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
        return ok(capped(`Tables in ${target}:\n${lines.join("\n")}`));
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
        const columnLines: string[] = [];
        // The column list gets half the budget; the sample rows get a quarter.
        let columnBytes = 0;
        for (const c of d.columns) {
          const parts = [`- ${c.name} ${c.type}`];
          if (!c.nullable) parts.push("NOT NULL");
          if (c.default !== null) parts.push(`DEFAULT ${c.default}`);
          if (d.primaryKey.includes(c.name)) parts.push("[PK]");
          const fk = fkByColumn.get(c.name);
          if (fk) parts.push(`→ ${fk.referencesTable}.${fk.referencesColumn}`);
          let line = parts.join(" ").replace(/\r\n|\r|\n/g, " ");
          if (line.length > MAX_COLUMN_LINE_CHARS) line = `${line.slice(0, MAX_COLUMN_LINE_CHARS)}…`;
          const cost = Buffer.byteLength(line) + 1;
          if (columnBytes + cost > maxBytes / 2) {
            columnLines.push(`(${d.columns.length - columnLines.length} more column(s) not shown)`);
            break;
          }
          columnLines.push(line);
          columnBytes += cost;
        }
        // Qualify the table: search_path (Postgres) and USE (MySQL) fall back to other schemas or
        // fail on unusual names; SQLite only has "main".
        const from =
          adapter.dialect === "sqlite"
            ? quoteIdent(adapter.dialect, d.table)
            : `${quoteIdent(adapter.dialect, d.schema)}.${quoteIdent(adapter.dialect, d.table)}`;
        const sample = await adapter.execute(`SELECT * FROM ${from} LIMIT 3`, target, { readOnly: true, timeoutMs });
        const sampleText = formatRows(sample.columns, sample.rows, { maxBytes: Math.floor(maxBytes / 4) }).text;
        return ok(
          capped(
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
          ),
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
      // Ask for one extra row so we can tell the model that more rows exist.
      const prepared = prepareReadOnlySql(sql, { maxRows: maxRows + 1, dialect: adapter.dialect });
      if (!prepared.ok) {
        return fail(`Rejected: ${prepared.error} Only a single read-only SELECT or WITH statement is allowed.`);
      }
      const limited = prepared.sql;
      const started = Date.now();
      try {
        const result = await adapter.execute(limited, target, { readOnly: true, timeoutMs });
        const more = result.rows.length > maxRows;
        const rows = more ? result.rows.slice(0, maxRows) : result.rows;
        // Leave room for the footer and hint so the whole response stays within maxBytes.
        const formatted = formatRows(result.columns, rows, { maxBytes: Math.max(1000, maxBytes - 300) });
        // Bytes win over rows: when the byte budget cut the table, paging alone does not help.
        const reason = formatted.truncated ? "bytes" : more ? "rows" : null;
        const footer = `${formatted.shownRows} row(s) shown · truncated: ${reason ? `yes (${reason})` : "no"} · ${Date.now() - started} ms`;
        const hint =
          reason === "bytes"
            ? "\nRow budget exhausted: the response hit its byte limit. Select fewer or narrower columns, or aggregate."
            : reason === "rows"
              ? "\nMore rows exist. Aggregate, filter, or page with LIMIT/OFFSET."
              : "";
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
      const text = clipText(
        await adapter.getSchemaText(schemaName),
        maxBytes,
        "\n…(schema truncated at the response byte budget; use list_tables and describe_table for the rest)",
      );
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text }] };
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
