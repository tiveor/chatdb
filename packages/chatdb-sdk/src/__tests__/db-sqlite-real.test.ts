import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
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
    await expect(adapter.execute("INSERT INTO customers (id, name) VALUES (3, 'Eve')")).rejects.toThrow(DatabaseError);
    const check = await adapter.execute("SELECT COUNT(*) AS n FROM customers");
    expect(check.rows[0]).toEqual({ n: 2 });
    await adapter.close();
  });
});
