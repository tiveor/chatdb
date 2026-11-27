import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolveDatabaseAdapter } from "../db/registry.js";
import { ensureDemoDatabase } from "../demo/index.js";
import { VERSION } from "../version.js";
import { createChatDBMcpServer } from "./server.js";

export interface McpCliOptions {
  database?: string;
  demo: boolean;
  schema?: string;
  maxRows: number;
  timeoutMs: number;
  help: boolean;
}

function positiveInt(value: string | undefined, flag: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${flag} must be a positive integer, got "${value}"`);
  return n;
}

export function parseMcpArgs(argv: string[], env: Record<string, string | undefined>): McpCliOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      db: { type: "string", short: "d" },
      database: { type: "string" },
      demo: { type: "boolean" },
      schema: { type: "string", short: "s" },
      "max-rows": { type: "string" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  return {
    database: values.db ?? values.database ?? env.CHATDB_DATABASE_URL ?? env.DATABASE_URL,
    demo: values.demo ?? false,
    schema: values.schema,
    maxRows: positiveInt(values["max-rows"], "--max-rows", 500),
    timeoutMs: positiveInt(values.timeout, "--timeout", 10_000),
    help: values.help ?? false,
  };
}

export function redactUrl(url: string): string {
  return url.replace(/\/\/([^:@/]+):([^@/]+)@/, "//$1:***@");
}

export function printMcpHelp(): void {
  console.log(`
chatdb mcp - read-only MCP server for your database (stdio)

USAGE:
  chatdb mcp --demo
  chatdb mcp --db <url>

OPTIONS:
  -d, --db <url>          Database URL (postgresql://, mysql://, or a SQLite file path)
      --demo              Use the bundled demo store (generated on first run)
  -s, --schema <name>     Default schema
      --max-rows <n>      Max rows per query (default: 500)
      --timeout <ms>      Per-query timeout in ms (default: 10000)
  -h, --help              Show this help

ENVIRONMENT:
  CHATDB_DATABASE_URL / DATABASE_URL   Used when --db is not given

CLIENT SETUP:
  claude mcp add chatdb -- npx -y @tiveor/chatdb mcp --demo
`);
}

/**
 * Drop the one ExperimentalWarning that node:sqlite emits on load. Node writes it to stderr, so it
 * never corrupts the protocol, but MCP clients surface stderr as server logs. Every other warning
 * still goes through the original emitter.
 */
export function silenceSqliteExperimentalWarning(): void {
  const original = process.emitWarning;
  process.emitWarning = function (this: unknown, warning: string | Error, ...rest: any[]) {
    const type = typeof rest[0] === "string" ? rest[0] : (rest[0]?.type ?? (warning as Error)?.name);
    const text = typeof warning === "string" ? warning : warning?.message;
    if (type === "ExperimentalWarning" && /\bSQLite\b/.test(text ?? "")) return;
    return (original as (...args: any[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
}

/** Entry point for `chatdb mcp`. stdout carries the MCP protocol; all logs go to stderr. */
export async function runMcpCli(argv: string[]): Promise<void> {
  silenceSqliteExperimentalWarning();
  let options: McpCliOptions;
  try {
    options = parseMcpArgs(argv, process.env);
  } catch (err: any) {
    console.error(`chatdb mcp: ${err.message}`);
    process.exit(1);
  }
  if (options.help) {
    printMcpHelp();
    return;
  }

  const url = options.demo ? await ensureDemoDatabase() : options.database;
  if (!url) {
    console.error("chatdb mcp: no database. Pass --db <url>, set DATABASE_URL, or use --demo.");
    process.exit(1);
  }

  const adapter = await resolveDatabaseAdapter(url, options.timeoutMs);
  const server = createChatDBMcpServer({
    adapter,
    schema: options.schema,
    maxRows: options.maxRows,
    timeoutMs: options.timeoutMs,
  });
  await server.connect(new StdioServerTransport());
  console.error(`chatdb mcp v${VERSION}: serving ${adapter.dialect} ${redactUrl(url)} (read-only)`);

  const shutdown = async () => {
    await server.close().catch(() => {});
    await adapter.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
