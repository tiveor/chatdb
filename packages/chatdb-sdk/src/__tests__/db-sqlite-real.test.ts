import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite, type SqliteDriverName } from "../db/sqlite-driver.js";
import { SQLiteAdapter } from "../db/sqlite.js";
import { DatabaseError } from "../utils/errors.js";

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
});
