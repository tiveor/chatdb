import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openSqlite } from "../db/sqlite-driver.js";
import { SQLiteAdapter } from "../db/sqlite.js";
import { createChatDBMcpServer } from "../mcp/server.js";
import type { DatabaseAdapter, QueryResultRaw, TableDescription } from "../db/types.js";
import type { DatabaseDialect } from "../types.js";

let dir: string;
let adapter: SQLiteAdapter;
let client: Client;

async function connect(options: { maxRows?: number } = {}) {
  const server = createChatDBMcpServer({ adapter, ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const c = new Client({ name: "test", version: "0.0.0" });
  await c.connect(clientTransport);
  return c;
}

const textOf = (result: any): string => result.content.map((c: any) => c.text).join("\n");

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "chatdb-mcp-"));
  const file = join(dir, "shop.sqlite");
  const conn = await openSqlite(file, { readOnly: false, driver: "node:sqlite" });
  conn.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), total INTEGER NOT NULL);
  `);
  const insC = conn.prepare("INSERT INTO customers (id, name) VALUES (?, ?)");
  const insO = conn.prepare("INSERT INTO orders (id, customer_id, total) VALUES (?, ?, ?)");
  for (let i = 1; i <= 3; i++) insC.run(i, `Customer ${i}`);
  for (let i = 1; i <= 20; i++) insO.run(i, (i % 3) + 1, i * 100);
  conn.close();
  adapter = new SQLiteAdapter(file);
  client = await connect();
});

afterAll(async () => {
  await client.close();
  await adapter.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("ChatDB MCP server", () => {
  it("exposes four read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["describe_table", "list_schemas", "list_tables", "run_sql"]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it("list_schemas marks the default", async () => {
    expect(textOf(await client.callTool({ name: "list_schemas", arguments: {} }))).toBe("- main (default)");
  });

  it("list_tables lists tables", async () => {
    const text = textOf(await client.callTool({ name: "list_tables", arguments: {} }));
    expect(text).toContain("- customers");
    expect(text).toContain("- orders");
  });

  it("describe_table shows keys and sample rows", async () => {
    const text = textOf(await client.callTool({ name: "describe_table", arguments: { table: "orders" } }));
    expect(text).toContain("Table main.orders");
    expect(text).toContain("- id INTEGER NOT NULL [PK]");
    expect(text).toContain("- customer_id INTEGER NOT NULL → customers.id");
    expect(text).toContain("Sample rows:");
    expect(text).toContain("| id | customer_id | total |");
  });

  it("describe_table reports unknown tables as errors", async () => {
    const result: any = await client.callTool({ name: "describe_table", arguments: { table: "nope" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("not found");
  });

  it("run_sql returns a table and a footer", async () => {
    const text = textOf(await client.callTool({
      name: "run_sql",
      arguments: { sql: "SELECT customer_id, SUM(total) AS revenue FROM orders GROUP BY 1 ORDER BY 1" },
    }));
    expect(text).toContain("| customer_id | revenue |");
    expect(text).toMatch(/3 row\(s\) shown · truncated: no · \d+ ms/);
  });

  it("run_sql truncates at maxRows and says so", async () => {
    const small = await connect({ maxRows: 5 });
    const text = textOf(await small.callTool({ name: "run_sql", arguments: { sql: "SELECT * FROM orders" } }));
    expect(text).toMatch(/5 row\(s\) shown · truncated: yes \(rows\)/);
    expect(text).toContain("More rows exist");
    await small.close();
  });

  it("run_sql rejects writes before touching the database", async () => {
    const result: any = await client.callTool({ name: "run_sql", arguments: { sql: "DELETE FROM orders" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Rejected");
  });

  it("run_sql reports database errors", async () => {
    const result: any = await client.callTool({ name: "run_sql", arguments: { sql: "SELECT * FROM missing_table" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Query failed");
  });

  it("serves the schema resource", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain("chatdb://schema/main");
    const res = await client.readResource({ uri: "chatdb://schema/main" });
    expect((res.contents[0] as any).text).toContain("orders(id INTEGER, customer_id INTEGER, total INTEGER)");
  });

  it("serves the explore-database prompt", async () => {
    const prompt = await client.getPrompt({ name: "explore-database" });
    expect((prompt.messages[0].content as any).text).toContain("list_tables");
  });
});

// A scripted adapter for output-size and SQL-shape checks that need data SQLite fixtures make awkward.
function fakeAdapter(
  dialect: DatabaseDialect,
  overrides: Partial<DatabaseAdapter> & { executed?: string[] } = {},
): DatabaseAdapter & { executed: string[] } {
  const executed: string[] = overrides.executed ?? [];
  const base: DatabaseAdapter = {
    dialect,
    defaultSchema: dialect === "sqlite" ? "main" : "public",
    async execute(sql: string): Promise<QueryResultRaw> {
      executed.push(sql);
      return { columns: ["id"], rows: [{ id: 1 }], rowCount: 1 };
    },
    async rawQuery() {
      return [];
    },
    async getSchemaText() {
      return "t(id integer)";
    },
    async listSchemas() {
      return ["public"];
    },
    async listTables() {
      return ["t"];
    },
    async getColumns() {
      return [];
    },
    async describeTable(table: string, schemaName?: string): Promise<TableDescription> {
      return { table, schema: schemaName ?? "public", columns: [{ name: "id", type: "integer", nullable: false, default: null }], primaryKey: [], foreignKeys: [] };
    },
    async estimateRowCounts() {
      return {};
    },
    async close() {},
  };
  return Object.assign(base, overrides, { executed });
}

async function connectTo(adapterIn: DatabaseAdapter, maxResponseBytes?: number) {
  const server = createChatDBMcpServer({ adapter: adapterIn, maxResponseBytes });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const c = new Client({ name: "test", version: "0.0.0" });
  await c.connect(clientTransport);
  return c;
}

const wideColumns = Array.from({ length: 1500 }, (_, i) => `c${i}_${"x".repeat(150)}`);

describe("ChatDB MCP server byte caps", () => {
  it("describe_table caps the column list and the whole response", async () => {
    const a = fakeAdapter("sqlite", {
      async describeTable(table: string) {
        return {
          table,
          schema: "main",
          columns: wideColumns.map((name) => ({ name, type: "TEXT", nullable: true, default: `'${"d".repeat(100)}'` })),
          primaryKey: [],
          foreignKeys: [],
        };
      },
      async execute() {
        return { columns: wideColumns, rows: [Object.fromEntries(wideColumns.map((c) => [c, "d".repeat(100)]))], rowCount: 1 };
      },
    });
    const c = await connectTo(a);
    const text = textOf(await c.callTool({ name: "describe_table", arguments: { table: "wide" } }));
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_000);
    expect(text).toMatch(/\(\d+ more column\(s\) not shown\)/);
    expect(text).toContain("Sample rows:");
    await c.close();
  });

  it("run_sql keeps wide rows within the budget and says the byte budget cut them", async () => {
    const a = fakeAdapter("sqlite", {
      async execute() {
        const row = Object.fromEntries(wideColumns.slice(0, 50).map((c) => [c, "v".repeat(150)]));
        return { columns: wideColumns.slice(0, 50), rows: Array.from({ length: 100 }, () => row), rowCount: 100 };
      },
    });
    const c = await connectTo(a);
    const text = textOf(await c.callTool({ name: "run_sql", arguments: { sql: "SELECT * FROM wide" } }));
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_000);
    expect(text).toMatch(/truncated: yes \(bytes\)/);
    expect(text).toContain("Row budget exhausted");
    expect(text).not.toContain("More rows exist");
    await c.close();
  });

  it("clips error messages that echo a huge value", async () => {
    const a = fakeAdapter("postgresql", {
      async execute() {
        throw new Error(`invalid input syntax for type integer: "${"z".repeat(3_000_000)}"`);
      },
    });
    const c = await connectTo(a);
    const result: any = await c.callTool({ name: "run_sql", arguments: { sql: "SELECT t::int FROM bigcell" } });
    expect(result.isError).toBe(true);
    expect(Buffer.byteLength(textOf(result))).toBeLessThanOrEqual(2048);
    expect(textOf(result)).toContain("Query failed: invalid input syntax");
    await c.close();
  });

  it("caps the schema resource with a truncation note", async () => {
    const a = fakeAdapter("sqlite", {
      async getSchemaText() {
        return Array.from({ length: 5000 }, (_, i) => `table_${i}(id integer, name text)`).join("\n");
      },
    });
    const c = await connectTo(a, 10_000);
    const res = await c.readResource({ uri: "chatdb://schema/main" });
    const text = (res.contents[0] as any).text as string;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(10_000);
    expect(text).toContain("schema truncated");
    await c.close();
  });
});

describe("describe_table sample query", () => {
  it.each([
    ["postgresql", 'SELECT * FROM "my app"."items" LIMIT 3'],
    ["mysql", "SELECT * FROM `my app`.`items` LIMIT 3"],
    ["sqlite", 'SELECT * FROM "items" LIMIT 3'],
  ] as const)("qualifies the table for %s", async (dialect, expected) => {
    const a = fakeAdapter(dialect);
    const c = await connectTo(a);
    const schema = dialect === "sqlite" ? "main" : "my app";
    await c.callTool({ name: "describe_table", arguments: { table: "items", schema } });
    expect(a.executed).toEqual([expected]);
    await c.close();
  });

  it("quotes a hostile schema name", async () => {
    const a = fakeAdapter("postgresql");
    const c = await connectTo(a);
    await c.callTool({ name: "describe_table", arguments: { table: "items", schema: 'my"; DROP TABLE x; --' } });
    expect(a.executed).toEqual(['SELECT * FROM "my""; DROP TABLE x; --"."items" LIMIT 3']);
    await c.close();
  });
});
