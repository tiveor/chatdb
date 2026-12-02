import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PostgresAdapter } from "../../db/postgres.js";
import { MySQLAdapter } from "../../db/mysql.js";
import { DatabaseError } from "../../utils/errors.js";

// Run against real servers. Each suite is skipped unless its connection URL is set:
//   CHATDB_TEST_PG_URL=postgresql://postgres:postgres@localhost:5432/chatdb_test
//   CHATDB_TEST_MYSQL_URL=mysql://root:root@127.0.0.1:3306/chatdb_test
// These tests call adapter.execute() directly, bypassing the SQL guard, so they check the
// second safety layer (read-only execution) on its own.
const PG_URL = process.env.CHATDB_TEST_PG_URL;
const MYSQL_URL = process.env.CHATDB_TEST_MYSQL_URL;
/** A schema (Postgres) or database (MySQL) name that the old sanitizer turned into another name. */
const PG_SCHEMA = "it my app";
const MYSQL_DB = "it_my app";

/** Resolves with the result or the error, whichever the promise settles with. */
function settle<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (err: unknown) => err,
  );
}

describe.skipIf(!PG_URL)("PostgresAdapter integration", () => {
  const adapter = new PostgresAdapter(PG_URL ?? "", 2, 5_000);

  const customerCount = async () =>
    (await adapter.rawQuery<{ n: number }>("SELECT COUNT(*)::int AS n FROM it_customers"))[0].n;

  beforeAll(async () => {
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders, it_customers");
    await adapter.rawQuery("CREATE TABLE it_customers (id serial PRIMARY KEY, name text NOT NULL)");
    await adapter.rawQuery(
      "CREATE TABLE it_orders (id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES it_customers(id), total int NOT NULL DEFAULT 0)",
    );
    await adapter.rawQuery("INSERT INTO it_customers (name) VALUES ('Ada'), ('Grace')");
    await adapter.rawQuery("ANALYZE it_customers");
    await adapter.rawQuery("CREATE VIEW it_v_customers AS SELECT id, upper(name) AS shout FROM it_customers");
    // Same table name in public and in a schema whose name needs quoting.
    await adapter.rawQuery(`DROP SCHEMA IF EXISTS "${PG_SCHEMA}" CASCADE`);
    await adapter.rawQuery(`CREATE SCHEMA "${PG_SCHEMA}"`);
    await adapter.rawQuery("DROP TABLE IF EXISTS it_items");
    await adapter.rawQuery("CREATE TABLE it_items (id int, secret text)");
    await adapter.rawQuery("INSERT INTO it_items VALUES (1, 'from public')");
    await adapter.rawQuery(`CREATE TABLE "${PG_SCHEMA}".it_items (id int, label text)`);
    await adapter.rawQuery(`INSERT INTO "${PG_SCHEMA}".it_items VALUES (2, 'from my app')`);
  });
  afterAll(async () => {
    await adapter.rawQuery("DROP VIEW IF EXISTS it_v_customers");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders, it_customers, it_items");
    await adapter.rawQuery(`DROP SCHEMA IF EXISTS "${PG_SCHEMA}" CASCADE`);
    await adapter.close();
  });

  it("runs queries in a schema whose name needs quoting, not in public", async () => {
    const result = await adapter.execute("SELECT * FROM it_items", PG_SCHEMA);
    expect(result.columns).toEqual(["id", "label"]);
    expect(result.rows).toEqual([{ id: 2, label: "from my app" }]);
    const d = await adapter.describeTable("it_items", PG_SCHEMA);
    expect(d.columns.map((c) => c.name)).toEqual(["id", "label"]);
  });

  it("rejects a schema that does not exist instead of falling back to public", async () => {
    await expect(adapter.execute("SELECT * FROM it_items", "it_no_such_schema")).rejects.toThrow(/does not exist/);
    await expect(adapter.execute("SELECT * FROM it_items", 'my"; DROP TABLE it_items; --')).rejects.toThrow(
      /does not exist/,
    );
    expect((await adapter.rawQuery("SELECT COUNT(*)::int AS n FROM it_items"))[0]).toEqual({ n: 1 });
  });

  it("lists and describes views, without keys or row estimates", async () => {
    expect(await adapter.listTables()).toContain("it_v_customers");
    const d = await adapter.describeTable("it_v_customers");
    expect(d.columns.map((c) => c.name)).toEqual(["id", "shout"]);
    expect(d.primaryKey).toEqual([]);
    expect(d.foreignKeys).toEqual([]);
    expect(await adapter.getSchemaText()).toContain("it_v_customers(id integer, shout text)");
    expect(await adapter.estimateRowCounts()).not.toHaveProperty("it_v_customers");
  });

  it("runs a plain SELECT", async () => {
    const result = await adapter.execute("SELECT name FROM it_customers ORDER BY id");
    expect(result.columns).toEqual(["name"]);
    expect(result.rows).toEqual([{ name: "Ada" }, { name: "Grace" }]);
  });

  it("rejects writes inside the read-only transaction even without the guard", async () => {
    await expect(adapter.execute("INSERT INTO it_customers (name) VALUES ('Eve')")).rejects.toThrow(/read-only/);
    const rows = await adapter.execute("SELECT COUNT(*)::int AS n FROM it_customers");
    expect(rows.rows[0]).toEqual({ n: 2 });
  });

  it("rejects a COMMIT that would escape the read-only transaction (extended query mode)", async () => {
    await expect(
      adapter.execute("SELECT 1; COMMIT; INSERT INTO it_customers (name) VALUES ('x')"),
    ).rejects.toThrow(/multiple commands/);
    expect(await customerCount()).toBe(2);
  });

  it("enforces the statement timeout", async () => {
    await expect(adapter.execute("SELECT pg_sleep(2)", "public", { timeoutMs: 200 })).rejects.toThrow(DatabaseError);
  });

  it("rejects cleanly when the backend is killed mid-query, and keeps working afterwards", async () => {
    const running = settle(adapter.execute("SELECT pg_sleep(3)", "public", { timeoutMs: 10_000 }));

    // Find the backend from a second pooled connection and terminate it.
    let pid: number | undefined;
    for (let attempt = 0; attempt < 50 && pid === undefined; attempt++) {
      const rows = await adapter.rawQuery<{ pid: number }>(
        "SELECT pid FROM pg_stat_activity WHERE query = 'SELECT pg_sleep(3)' AND pid <> pg_backend_pid()",
      );
      pid = rows[0]?.pid;
      if (pid === undefined) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(pid).toBeDefined();
    await adapter.rawQuery("SELECT pg_terminate_backend($1)", [pid]);

    const outcome = await running;
    expect(outcome).toBeInstanceOf(DatabaseError);

    // The broken client was dropped from the pool; new queries get a healthy one.
    for (let i = 0; i < 3; i++) {
      const result = await adapter.execute("SELECT COUNT(*)::int AS n FROM it_customers");
      expect(result.rows[0]).toEqual({ n: 2 });
    }
  });

  it("describes tables with keys", async () => {
    const d = await adapter.describeTable("it_orders");
    expect(d.table).toBe("it_orders");
    expect(d.schema).toBe("public");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "it_customers", referencesColumn: "id" }]);
    expect(d.columns.map((c) => c.name)).toEqual(["id", "customer_id", "total"]);
    expect(d.columns.find((c) => c.name === "total")).toMatchObject({ type: "integer", nullable: false, default: "0" });
  });

  it("resolves table names case-insensitively and rejects unknown tables", async () => {
    expect((await adapter.describeTable("IT_CUSTOMERS")).table).toBe("it_customers");
    await expect(adapter.describeTable("it_missing")).rejects.toThrow(/not found/);
  });

  it("estimates row counts after ANALYZE", async () => {
    const counts = await adapter.estimateRowCounts();
    expect(counts["it_customers"]).toBe(2);
    // Never analyzed: reltuples is -1 on Postgres 14+, so the table has no estimate.
    expect(counts).not.toHaveProperty("it_orders");
  });
});

describe.skipIf(!MYSQL_URL)("MySQLAdapter integration", () => {
  const adapter = new MySQLAdapter(MYSQL_URL ?? "", 2, 5_000);

  const customerCount = async () =>
    Number((await adapter.rawQuery<{ n: number }>("SELECT COUNT(*) AS n FROM it_customers"))[0].n);

  beforeAll(async () => {
    await adapter.rawQuery("DROP TABLE IF EXISTS it_evil");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_customers");
    await adapter.rawQuery("CREATE TABLE it_customers (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL)");
    await adapter.rawQuery(
      "CREATE TABLE it_orders (id INT AUTO_INCREMENT PRIMARY KEY, customer_id INT NOT NULL, total INT NOT NULL DEFAULT 0, FOREIGN KEY (customer_id) REFERENCES it_customers(id))",
    );
    await adapter.rawQuery("INSERT INTO it_customers (name) VALUES ('Ada'), ('Grace')");
    await adapter.rawQuery("INSERT INTO it_orders (customer_id, total) VALUES (1, 5)");
    // Refreshes the cached TABLE_ROWS that MySQL 8 serves from information_schema.
    await adapter.rawQuery("ANALYZE TABLE it_customers, it_orders");
    await adapter.rawQuery("CREATE OR REPLACE VIEW it_v_customers AS SELECT id, UPPER(name) AS shout FROM it_customers");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_nullable");
    await adapter.rawQuery("CREATE TABLE it_nullable (id INT PRIMARY KEY, note VARCHAR(20) NULL, word VARCHAR(20) NULL DEFAULT 'NULL')");
    await adapter.rawQuery(`DROP DATABASE IF EXISTS \`${MYSQL_DB}\``);
    await adapter.rawQuery(`CREATE DATABASE \`${MYSQL_DB}\``);
    await adapter.rawQuery(`CREATE TABLE \`${MYSQL_DB}\`.it_items (id INT, label VARCHAR(20))`);
    await adapter.rawQuery(`INSERT INTO \`${MYSQL_DB}\`.it_items VALUES (2, 'from my app')`);
  });
  afterAll(async () => {
    await adapter.rawQuery("DROP VIEW IF EXISTS it_v_customers");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_evil");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_nullable");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_customers");
    await adapter.rawQuery(`DROP DATABASE IF EXISTS \`${MYSQL_DB}\``);
    await adapter.close();
  });

  it("runs queries in a database whose name needs quoting", async () => {
    const result = await adapter.execute("SELECT * FROM it_items", MYSQL_DB);
    expect(result.rows).toEqual([{ id: 2, label: "from my app" }]);
    // USE outlives release(): the connection must be back in the URL's database afterwards.
    const single = new MySQLAdapter(MYSQL_URL ?? "", 1, 5_000);
    try {
      await single.execute("SELECT 1", MYSQL_DB);
      const [row] = await single.rawQuery<{ d: string }>("SELECT DATABASE() AS d");
      expect(row.d).toBe(single.defaultSchema);
    } finally {
      await single.close();
    }
    await expect(adapter.execute("SELECT 1", "it_my`; DROP TABLE it_customers; --")).rejects.toThrow(DatabaseError);
    expect(await customerCount()).toBe(2);
  });

  it("lists and describes views, without keys or row estimates", async () => {
    expect(await adapter.listTables()).toContain("it_v_customers");
    const d = await adapter.describeTable("it_v_customers");
    expect(d.columns.map((c) => c.name)).toEqual(["id", "shout"]);
    expect(d.primaryKey).toEqual([]);
    expect(d.foreignKeys).toEqual([]);
    expect(await adapter.getSchemaText()).toMatch(/it_v_customers\(id int, shout \w+\)/);
    expect(await adapter.estimateRowCounts()).not.toHaveProperty("it_v_customers");
  });

  it("reports no default for a nullable column without one, on MySQL and MariaDB alike", async () => {
    const d = await adapter.describeTable("it_nullable");
    expect(d.columns.find((c) => c.name === "note")).toMatchObject({ nullable: true, default: null });
    // A string default of 'NULL': MariaDB quotes it, so it survives. MySQL 8 reports it bare,
    // the same as no default, so it reads as null there.
    expect([null, "'NULL'"]).toContain(d.columns.find((c) => c.name === "word")?.default);
  });

  it("runs a plain SELECT", async () => {
    const result = await adapter.execute("SELECT name FROM it_customers ORDER BY id");
    expect(result.columns).toEqual(["name"]);
    expect(result.rows).toEqual([{ name: "Ada" }, { name: "Grace" }]);
  });

  it("rejects writes inside the read-only transaction even without the guard", async () => {
    await expect(adapter.execute("INSERT INTO it_customers (name) VALUES ('Eve')")).rejects.toThrow(/READ ONLY/i);
    const rows = await adapter.execute("SELECT COUNT(*) AS n FROM it_customers");
    expect(Number(rows.rows[0].n)).toBe(2);
  });

  it("rejects multiple statements", async () => {
    await expect(
      adapter.execute("SELECT 1; INSERT INTO it_customers (name) VALUES ('x')"),
    ).rejects.toThrow(DatabaseError);
    expect(await customerCount()).toBe(2);
  });

  // DDL commits implicitly and then runs outside the READ ONLY transaction; the read-only
  // session characteristic is what stops it.
  it("rejects CREATE TABLE", async () => {
    await expect(adapter.execute("CREATE TABLE it_evil (a int)")).rejects.toThrow(/READ ONLY/i);
    const tables = await adapter.rawQuery(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'it_evil'",
    );
    expect(tables).toEqual([]);
  });

  it("rejects TRUNCATE TABLE", async () => {
    // it_customers is referenced by a foreign key, so InnoDB may refuse it for that reason too.
    await expect(adapter.execute("TRUNCATE TABLE it_customers")).rejects.toThrow(DatabaseError);
    expect(await customerCount()).toBe(2);
    // it_orders is not referenced, so only the read-only session stops this one.
    await expect(adapter.execute("TRUNCATE TABLE it_orders")).rejects.toThrow(/READ ONLY/i);
    const orders = await adapter.rawQuery<{ n: number }>("SELECT COUNT(*) AS n FROM it_orders");
    expect(Number(orders[0].n)).toBe(1);
  });

  it("rejects ALTER TABLE", async () => {
    await expect(adapter.execute("ALTER TABLE it_customers ADD COLUMN z int")).rejects.toThrow(/READ ONLY/i);
    const columns = await adapter.rawQuery<{ COLUMN_NAME: string }>(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'it_customers'",
    );
    expect(columns.map((c) => c.COLUMN_NAME).sort()).toEqual(["id", "name"]);
  });

  it("enforces the statement timeout", async () => {
    const started = Date.now();
    const outcome = await settle(adapter.execute("SELECT SLEEP(2) AS s", undefined, { timeoutMs: 300 }));
    const elapsed = Date.now() - started;
    // MariaDB aborts the statement (max_statement_time). MySQL 8 interrupts SLEEP through
    // max_execution_time, and SLEEP then returns 1 instead of raising an error.
    if (outcome instanceof Error) {
      expect(outcome).toBeInstanceOf(DatabaseError);
    } else {
      expect(Number((outcome as { rows: Array<{ s: unknown }> }).rows[0].s)).toBe(1);
    }
    expect(elapsed).toBeLessThan(1_500);
  });

  it("resets the session timeout before the connection returns to the pool", async () => {
    // One connection, so rawQuery is guaranteed to reuse the one execute() configured.
    const single = new MySQLAdapter(MYSQL_URL ?? "", 1, 5_000);
    try {
      await settle(single.execute("SELECT SLEEP(1) AS s", undefined, { timeoutMs: 300 }));
      const started = Date.now();
      const rows = await single.rawQuery<{ s: unknown }>("SELECT SLEEP(1) AS s");
      // SLEEP returns 0 when it is not interrupted.
      expect(Number(rows[0].s)).toBe(0);
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
      // The session is read-write again.
      await single.rawQuery("CREATE TEMPORARY TABLE it_tmp (a int)");
      await single.rawQuery("DROP TEMPORARY TABLE it_tmp");
    } finally {
      await single.close();
    }
  });

  it("describes tables with keys", async () => {
    const d = await adapter.describeTable("it_orders");
    expect(d.table).toBe("it_orders");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "it_customers", referencesColumn: "id" }]);
    expect(d.columns.map((c) => c.name)).toEqual(["id", "customer_id", "total"]);
    const total = d.columns.find((c) => c.name === "total");
    // MySQL 8 reports "int"; MariaDB reports "int(11)".
    expect(total?.type).toMatch(/^int\b/);
    expect(total).toMatchObject({ nullable: false, default: "0" });
  });

  it("resolves table names case-insensitively and rejects unknown tables", async () => {
    expect((await adapter.describeTable("IT_CUSTOMERS")).table).toBe("it_customers");
    await expect(adapter.describeTable("it_missing")).rejects.toThrow(/not found/);
  });

  it("estimates row counts", async () => {
    const counts = await adapter.estimateRowCounts();
    expect(Object.keys(counts)).toEqual(expect.arrayContaining(["it_customers", "it_orders"]));
    // InnoDB TABLE_ROWS is an estimate; after ANALYZE TABLE it is exact for tiny tables, but
    // allow some slack rather than depend on the storage engine's sampling.
    expect(counts["it_customers"]).toBeGreaterThanOrEqual(1);
    expect(counts["it_customers"]).toBeLessThanOrEqual(10);
  });
});
