import { spawn, type ChildProcess } from "node:child_process";
import type { SqliteDriverName } from "./sqlite-driver.js";

/**
 * Runs SQLite queries in a separate Node.js process so a runaway query can be stopped.
 *
 * Why a child process and not a worker thread: both drivers execute a statement inside one
 * synchronous native call (sqlite3_step loops in C). Worker#terminate() only interrupts
 * JavaScript, so it never returns while SQLite is busy, and neither driver exposes
 * sqlite3_interrupt(). Killing a process is the only thing that reliably stops the query.
 *
 * Why the code is a string passed to `node -e`: tsup bundles each entry into a single file
 * (dist/index.js, dist/index.cjs, dist/cli/index.js), so a separate runner file would need its
 * own entry and a path that resolves from every build and from TypeScript source under vitest.
 * A self-contained script has no path to resolve. It loads the driver itself with createRequire,
 * anchored at this module, so better-sqlite3 is found where the library is installed.
 */
const RUNNER_SOURCE = String.raw`
"use strict";
const { createRequire } = require("node:module");
const { Worker } = require("node:worker_threads");
const config = JSON.parse(process.argv[1]);

// Watchdog: if the parent dies without killing us (SIGKILL, crash) while a query is running,
// the main thread is stuck in native code and cannot react. A thread can still see the parent
// change and kill this process.
const parentPid = process.ppid;
new Worker(
  "const p = " + parentPid + "; setInterval(() => { if (process.ppid !== p) process.kill(process.pid, 'SIGKILL'); }, 500);",
  { eval: true },
).unref();
process.on("disconnect", () => process.exit(0));

const req = createRequire(config.base);

function openBetter(Database) {
  const db = new Database(config.path, { readonly: true });
  return {
    driver: "better-sqlite3",
    run(sql) {
      const stmt = db.prepare(sql);
      if (stmt.reader !== true) throw new Error("Only statements that return rows are allowed");
      const rows = stmt.all();
      let columns;
      if (rows.length > 0) columns = Object.keys(rows[0]);
      else {
        try { columns = stmt.columns().map((c) => c.name); } catch { columns = []; }
      }
      return { columns, rows };
    },
  };
}

function openNode(DatabaseSync) {
  const db = new DatabaseSync(config.path, { readOnly: true });
  return {
    driver: "node:sqlite",
    run(sql) {
      const stmt = db.prepare(sql);
      // StatementSync.columns() exists from Node 22.16 / 23.11. Without it there is no way to
      // tell, so fail closed instead of running a statement that may write.
      if (typeof stmt.columns !== "function") {
        throw new Error("This Node.js version's node:sqlite cannot inspect statements. Use Node.js >= 22.16 or install better-sqlite3.");
      }
      const meta = stmt.columns();
      if (meta.length === 0) throw new Error("Only statements that return rows are allowed");
      // node:sqlite returns null-prototype rows; copy them into plain objects.
      const rows = stmt.all().map((row) => ({ ...row }));
      return { columns: rows.length > 0 ? Object.keys(rows[0]) : meta.map((c) => c.name), rows };
    },
  };
}

function open() {
  if (config.driver !== "node:sqlite") {
    let Database = null;
    try {
      const mod = req("better-sqlite3");
      Database = mod.default || mod;
    } catch {}
    if (Database) return openBetter(Database);
    if (config.driver === "better-sqlite3") {
      throw new Error("SQLite driver better-sqlite3 is not installed. Install it: npm install better-sqlite3");
    }
  }
  let nodeSqlite = null;
  try { nodeSqlite = req("node:sqlite"); } catch {}
  if (!nodeSqlite || !nodeSqlite.DatabaseSync) {
    throw new Error("No SQLite driver available. Use Node.js >= 22.16 or install better-sqlite3.");
  }
  return openNode(nodeSqlite.DatabaseSync);
}

let conn = null;
let openError = null;
try { conn = open(); } catch (err) { openError = err; }

process.on("message", (msg) => {
  let reply;
  try {
    if (openError) throw openError;
    const { columns, rows } = conn.run(msg.sql);
    reply = { id: msg.id, ok: true, columns, rows };
  } catch (err) {
    reply = { id: msg.id, ok: false, message: String((err && err.message) || err) };
  }
  try {
    process.send(reply);
  } catch (err) {
    // Rows the IPC serializer cannot carry: report instead of dying silently.
    process.send({ id: msg.id, ok: false, message: "Could not return the result: " + String((err && err.message) || err) });
  }
});
`;

export interface SqliteRunnerResult {
  columns: string[];
  rows: Record<string, unknown>[];
}

export class SqliteQueryTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Query timed out after ${timeoutMs} ms`);
    this.name = "SqliteQueryTimeoutError";
  }
}

interface Pending {
  id: number;
  resolve: (r: SqliteRunnerResult) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/** Live runner processes, killed when the parent exits so none outlive it. */
const liveChildren = new Set<ChildProcess>();
let exitHookInstalled = false;
function trackChild(child: ChildProcess): void {
  liveChildren.add(child);
  child.once("exit", () => liveChildren.delete(child));
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", () => {
      for (const c of liveChildren) c.kill("SIGKILL");
    });
  }
}

/** Anchor for createRequire in the runner: this module's URL (ESM) or file path (CJS). */
function moduleBase(): string {
  // The CJS build has no import.meta.url (but has __filename); ESM has no __filename.
  const url = import.meta.url;
  if (url) return url;
  if (typeof __filename !== "undefined") return __filename;
  return process.cwd() + "/";
}

/**
 * One read-only SQLite connection in a child process. Queries run one at a time; a query that
 * exceeds its timeout kills the process, and the next query starts a fresh one.
 */
export class SqliteQueryRunner {
  private child: ChildProcess | null = null;
  private pending: Pending | null = null;
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly path: string,
    private readonly driver?: SqliteDriverName,
  ) {}

  /** Run a query. Calls are serialized, and the timeout counts from when the query starts. */
  run(sql: string, timeoutMs: number): Promise<SqliteRunnerResult> {
    const result = this.queue.then(() => this.runNow(sql, timeoutMs));
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** Kill the process. A query in flight is rejected. */
  close(): void {
    const child = this.child;
    this.child = null;
    if (child) child.kill("SIGKILL");
    this.failPending(new Error("SQLite connection closed"));
  }

  /** The current child process, for tests. */
  get process(): ChildProcess | null {
    return this.child;
  }

  private runNow(sql: string, timeoutMs: number): Promise<SqliteRunnerResult> {
    return new Promise<SqliteRunnerResult>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = this.ensureChild();
      } catch (err) {
        reject(err as Error);
        return;
      }
      const pending: Pending = { id: this.nextId++, resolve, reject };
      this.pending = pending;
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          if (this.pending !== pending) return;
          // The process cannot be interrupted while SQLite runs, so drop it entirely.
          if (this.child === child) this.child = null;
          child.kill("SIGKILL");
          this.failPending(new SqliteQueryTimeoutError(timeoutMs));
        }, timeoutMs);
      }
      this.setRef(child, true);
      child.send({ id: pending.id, sql }, (err) => {
        if (err && this.pending === pending) this.failPending(err);
      });
    });
  }

  private ensureChild(): ChildProcess {
    if (this.child) return this.child;
    const config = JSON.stringify({ path: this.path, driver: this.driver, base: moduleBase() });
    const child = spawn(
      process.execPath,
      // --no-warnings drops node:sqlite's ExperimentalWarning; the runner has nothing else to warn about.
      ["--no-warnings", "--input-type=commonjs", "-e", RUNNER_SOURCE, config],
      // stdout is ignored on purpose: the MCP server speaks JSON-RPC on the parent's stdout.
      { stdio: ["ignore", "ignore", "inherit", "ipc"], serialization: "advanced", windowsHide: true },
    );
    trackChild(child);
    child.on("message", (msg: any) => {
      const pending = this.pending;
      // Ignore anything that is not the reply to the query in flight on this process.
      if (this.child !== child || !pending || msg?.id !== pending.id) return;
      this.pending = null;
      clearTimeout(pending.timer);
      this.setRef(child, false);
      if (msg.ok) pending.resolve({ columns: msg.columns, rows: msg.rows });
      else pending.reject(new Error(msg.message));
    });
    child.on("error", (err) => {
      if (this.child !== child) return;
      this.child = null;
      this.failPending(err);
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.failPending(new Error(`SQLite query process exited unexpectedly (${signal ?? `code ${code}`})`));
    });
    this.child = child;
    this.setRef(child, false);
    return child;
  }

  private failPending(err: Error): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.reject(err);
  }

  /** Keep the parent alive only while a query is in flight, so an unclosed adapter never blocks exit. */
  private setRef(child: ChildProcess, ref: boolean): void {
    const channel = (child as any).channel;
    if (ref) {
      child.ref();
      channel?.ref?.();
    } else {
      child.unref();
      channel?.unref?.();
    }
  }
}
