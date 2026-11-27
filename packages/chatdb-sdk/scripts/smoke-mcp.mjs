// Usage: node scripts/smoke-mcp.mjs <command> [args...]
// Spawns the given MCP server over stdio and checks the core tools end to end.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: node scripts/smoke-mcp.mjs <command> [args...]");
  process.exit(2);
}

const transport = new StdioClientTransport({ command, args, stderr: "inherit", env: process.env });
const client = new Client({ name: "chatdb-smoke", version: "0.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
assert.deepEqual(tools.map((t) => t.name).sort(), ["describe_table", "list_schemas", "list_tables", "run_sql"]);

const tables = await client.callTool({ name: "list_tables", arguments: {} });
assert.match(tables.content[0].text, /orders/);

const count = await client.callTool({ name: "run_sql", arguments: { sql: "SELECT COUNT(*) AS n FROM orders" } });
assert.notEqual(count.isError, true, count.content[0].text);
assert.match(count.content[0].text, /\| n \|/);

const blocked = await client.callTool({ name: "run_sql", arguments: { sql: "DELETE FROM orders" } });
assert.equal(blocked.isError, true);

await client.close();
console.log("smoke ok");
