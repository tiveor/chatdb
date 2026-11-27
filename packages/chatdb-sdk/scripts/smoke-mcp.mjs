// Usage: node scripts/smoke-mcp.mjs <command> [args...]
// Spawns the given MCP server over stdio and checks the core tools end to end.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

/** Spawn the server raw, optionally send an initialize request, and wait for it to exit. */
function runRaw(spawnArgs, { initialize, deadlineMs }) {
  return new Promise((resolve) => {
    const child = spawn(command, spawnArgs, { stdio: ["pipe", "pipe", "pipe"], env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const started = Date.now();
    let closedAt = started;
    const killer = setTimeout(() => child.kill("SIGKILL"), deadlineMs);
    child.on("exit", (code, signal) => {
      clearTimeout(killer);
      resolve({ code, signal, stdout, stderr, sinceClose: Date.now() - closedAt });
    });
    if (initialize) {
      const init = {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } },
      };
      child.stdin.write(JSON.stringify(init) + "\n");
      // Close stdin once the server has answered, as a client does when it goes away.
      const waitForAnswer = setInterval(() => {
        if (!stdout.includes('"id":1')) return;
        clearInterval(waitForAnswer);
        closedAt = Date.now();
        child.stdin.end();
      }, 20);
    } else {
      child.stdin.end();
    }
  });
}

// The server exits by itself when the client closes stdin.
const closed = await runRaw(args, { initialize: true, deadlineMs: 15_000 });
assert.equal(closed.signal, null, `server did not exit after stdin closed (killed); stderr: ${closed.stderr}`);
assert.equal(closed.code, 0, closed.stderr);
assert.ok(closed.sinceClose < 5000, `server took ${closed.sinceClose} ms to exit after stdin closed`);

// A database that cannot be reached fails at startup, with the password redacted.
const demo = args.indexOf("--demo");
if (demo !== -1) {
  const badArgs = [...args];
  badArgs.splice(demo, 1, "--db", "postgresql://smoke:Sm0keSecret@127.0.0.1:1/x", "--timeout", "3000");
  const bad = await runRaw(badArgs, { initialize: false, deadlineMs: 30_000 });
  assert.equal(bad.code, 1, `expected exit 1, got ${bad.code ?? bad.signal}; stderr: ${bad.stderr}`);
  assert.match(bad.stderr, /chatdb mcp: cannot connect to postgresql:\/\/smoke:\*\*\*@127\.0\.0\.1:1\/x/);
  assert.doesNotMatch(bad.stderr, /Sm0keSecret/);
  assert.doesNotMatch(bad.stderr, /\n\s+at /, "no stack trace");
}

console.log("smoke ok");
