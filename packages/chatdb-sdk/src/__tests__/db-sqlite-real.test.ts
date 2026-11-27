import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite, type SqliteDriverName } from "../db/sqlite-driver.js";
import { SQLiteAdapter } from "../db/sqlite.js";
import { DatabaseError } from "../utils/errors.js";

const RUNAWAY = "WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM r) SELECT count(*) AS n FROM r";
const CARTESIAN =
  "WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM r WHERE x < 100000) SELECT count(*) AS n FROM r a, r b";

let dir: string;
let file: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "chatdb-sqlite-"));
  file = join(dir, "fixture.sqlite");
  const conn = await openSqlite(file, { readOnly: false, driver: "node:sqlite" });
  conn.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, region TEXT DEFAULT 'West');
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      total_cents INTEGER NOT NULL
    );
    INSERT INTO customers (id, name) VALUES (1, 'Ada'), (2, 'Grace');
    INSERT INTO orders (id, customer_id, total_cents) VALUES (1, 1, 1200), (2, 1, 800), (3, 2, 500);
    CREATE VIEW customer_totals AS
      SELECT c.name AS name, SUM(o.total_cents) AS total FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id;
    CREATE TABLE blobs (id INTEGER PRIMARY KEY, data BLOB);
    INSERT INTO blobs VALUES (1, x'00ff10');
  `);
  conn.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.each<SqliteDriverName>(["better-sqlite3", "node:sqlite"])("SQLiteAdapter on a real file (%s)", (driver) => {
  it("runs SELECT and returns plain objects", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const result = await adapter.execute("SELECT id, name FROM customers ORDER BY id");
    expect(result.rows).toEqual([{ id: 1, name: "Ada" }, { id: 2, name: "Grace" }]);
    expect(Object.getPrototypeOf(result.rows[0])).toBe(Object.prototype);
    await adapter.close();
  });

  it("returns column names for empty results", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const result = await adapter.execute("SELECT id, name FROM customers WHERE id < 0");
    expect(result.columns).toEqual(["id", "name"]);
    await adapter.close();
  });

  it("rejects writes at the database level", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    // RETURNING makes the INSERT return rows, so it passes the statement check and must be
    // stopped by the read-only connection itself.
    const write = adapter.execute("INSERT INTO customers (id, name) VALUES (3, 'Eve') RETURNING id");
    await expect(write).rejects.toThrow(DatabaseError);
    await expect(write).rejects.toThrow("attempt to write a readonly database");
    const check = await adapter.execute("SELECT COUNT(*) AS n FROM customers");
    expect(check.rows[0]).toEqual({ n: 2 });
    await adapter.close();
  });

  it("runs CTEs and table-valued pragma functions", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const cte = await adapter.execute("WITH c AS (SELECT id FROM customers) SELECT COUNT(*) AS n FROM c");
    expect(cte.rows).toEqual([{ n: 2 }]);
    const info = await adapter.execute("SELECT name FROM pragma_table_info('customers') ORDER BY cid");
    expect(info.rows.map((r) => r.name)).toEqual(["id", "name", "region"]);
    await adapter.close();
  });

  it("rejects VACUUM INTO and creates no file", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const target = join(dir, `vacuum-${driver.replace(":", "_")}.db`);
    await expect(adapter.execute(`VACUUM INTO '${target}'`)).rejects.toThrow(
      "Only statements that return rows are allowed",
    );
    expect(existsSync(target)).toBe(false);
    await adapter.close();
  });

  it.each([
    ["ATTACH", (d: string) => `ATTACH DATABASE '${join(d, "attached.db")}' AS x`],
    ["CREATE TEMP TABLE", () => "CREATE TEMP TABLE tt(a)"],
    ["PRAGMA assignment", () => "PRAGMA writable_schema=1"],
  ])("rejects %s", async (_label, build) => {
    const adapter = new SQLiteAdapter(file, driver);
    await expect(adapter.execute(build(dir))).rejects.toThrow("Only statements that return rows are allowed");
    // Nothing persisted on the cached connection.
    const dbs = await adapter.execute("SELECT name FROM pragma_database_list ORDER BY seq");
    expect(dbs.rows.map((r) => r.name)).not.toContain("x");
    await expect(adapter.execute("SELECT * FROM temp.tt")).rejects.toThrow(/no such table/);
    expect(existsSync(join(dir, "attached.db"))).toBe(false);
    await adapter.close();
  });

  it("describes a table with primary and foreign keys", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const d = await adapter.describeTable("orders");
    expect(d.table).toBe("orders");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.columns.map((c) => c.name)).toEqual(["id", "customer_id", "total_cents"]);
    expect(d.columns.find((c) => c.name === "customer_id")?.nullable).toBe(false);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "customers", referencesColumn: "id" }]);
    await adapter.close();
  });

  it("matches table names case-insensitively and rejects unknown tables", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    expect((await adapter.describeTable("CUSTOMERS")).table).toBe("customers");
    await expect(adapter.describeTable("nope")).rejects.toThrow(/not found.*customers/);
    await adapter.close();
  });

  it("reports column defaults", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const d = await adapter.describeTable("customers");
    expect(d.columns.find((c) => c.name === "region")?.default).toBe("'West'");
    await adapter.close();
  });

  it("returns BLOBs with the driver's native type", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const { rows } = await adapter.execute("SELECT data FROM blobs");
    const data = rows[0].data as Uint8Array;
    expect(data).toBeInstanceOf(Uint8Array);
    expect([...data]).toEqual([0x00, 0xff, 0x10]);
    if (driver === "better-sqlite3") expect(Buffer.isBuffer(data)).toBe(true);
    await adapter.close();
  });

  it("stops a runaway query on timeout and keeps answering afterwards", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    await adapter.execute("SELECT 1 AS warm");
    const started = Date.now();
    const runaway = adapter.execute(RUNAWAY, undefined, { timeoutMs: 300 });
    await expect(runaway).rejects.toThrow(DatabaseError);
    await expect(runaway).rejects.toThrow("Query timed out after 300 ms");
    expect(Date.now() - started).toBeLessThan(1500);
    const after = await adapter.execute("SELECT COUNT(*) AS n FROM customers");
    expect(after.rows).toEqual([{ n: 2 }]);
    await adapter.close();
  });

  it("applies the adapter's default timeout", async () => {
    const adapter = new SQLiteAdapter(file, driver, 300);
    await expect(adapter.execute(CARTESIAN)).rejects.toThrow("Query timed out after 300 ms");
    expect((await adapter.execute("SELECT 2 AS n")).rows).toEqual([{ n: 2 }]);
    await adapter.close();
  });

  it("runs many sequential queries", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    for (let i = 0; i < 200; i++) {
      const { rows } = await adapter.execute(`SELECT ${i} AS i`);
      expect(rows).toEqual([{ i }]);
    }
    await adapter.close();
  });

  it("keeps concurrent replies with their own calls", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const calls = Array.from({ length: 50 }, (_, i) =>
      i % 10 === 3
        ? adapter.execute(`SELECT * FROM missing_${i}`).then(
            () => "unexpected",
            (err: Error) => err.message,
          )
        : adapter.execute(`SELECT ${i} AS i`).then((r) => r.rows),
    );
    const results = await Promise.all(calls);
    results.forEach((r, i) => {
      if (i % 10 === 3) expect(r).toMatch(new RegExp(`no such table: missing_${i}$`));
      else expect(r).toEqual([{ i }]);
    });
    await adapter.close();
  });

  it("does not let a timed-out query's reply leak into later calls", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const runaway = adapter.execute(RUNAWAY, undefined, { timeoutMs: 200 });
    const next = adapter.execute("SELECT 'next' AS v");
    await expect(runaway).rejects.toThrow("timed out");
    expect((await next).rows).toEqual([{ v: "next" }]);
    await adapter.close();
  });

  it("close() kills the query process and rejects a query in flight", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    await adapter.execute("SELECT 1");
    const child = (adapter as any).runner.process as ChildProcess;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    const inFlight = adapter.execute(RUNAWAY, undefined, { timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 50));
    await adapter.close();
    await expect(inFlight).rejects.toThrow("closed");
    await exited;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect((adapter as any).runner).toBeNull();
    expect((adapter as any).conn).toBeNull();
  });

  it("describes a view", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    expect(await adapter.listTables()).toContain("customer_totals");
    const d = await adapter.describeTable("customer_totals");
    expect(d.columns.map((c) => c.name)).toEqual(["name", "total"]);
    expect(d.primaryKey).toEqual([]);
    expect(d.foreignKeys).toEqual([]);
    const cols = await adapter.getColumns();
    expect(cols.filter((c) => c.tableName === "customer_totals").map((c) => c.columnName)).toEqual(["name", "total"]);
    await adapter.close();
  });

  it("rejects an unknown schema", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    await expect(adapter.listTables("nope")).rejects.toThrow(DatabaseError);
    await expect(adapter.listTables("nope")).rejects.toThrow('SQLite only has the "main" schema');
    await expect(adapter.describeTable("customers", "nope")).rejects.toThrow('only has the "main" schema');
    expect(await adapter.listTables("main")).toContain("customers");
    await adapter.close();
  });

  it("reports a missing file as a DatabaseError", async () => {
    const adapter = new SQLiteAdapter(join(dir, "does-not-exist.db"), driver);
    await expect(adapter.execute("SELECT 1")).rejects.toThrow(DatabaseError);
    await adapter.close();
  });
});
