import { describe, it, expect, vi, beforeEach } from "vitest";
import { DatabaseError } from "../utils/errors.js";

const mockConn = {
  query: vi.fn(),
  release: vi.fn(),
};
const mockPool = {
  query: vi.fn(),
  end: vi.fn(),
  getConnection: vi.fn().mockResolvedValue(mockConn),
};

vi.mock("mysql2/promise", () => ({
  default: {
    createPool: vi.fn().mockImplementation(() => mockPool),
  },
}));

const { MySQLAdapter } = await import("../db/mysql.js");

describe("MySQLAdapter", () => {
  let adapter: InstanceType<typeof MySQLAdapter>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockConn.query.mockReset();
    mockPool.getConnection.mockResolvedValue(mockConn);
    adapter = new MySQLAdapter("mysql://root:pass@localhost:3306/mydb", 5, 10_000);
  });

  it("has correct dialect", () => {
    expect(adapter.dialect).toBe("mysql");
  });

  it("extracts database name from connection string", () => {
    expect(adapter.defaultSchema).toBe("mydb");
  });

  it("extracts database name with query params", () => {
    const a = new MySQLAdapter("mysql://root@localhost/testdb?charset=utf8", 5, 10_000);
    expect(a.defaultSchema).toBe("testdb");
  });

  it("falls back to mysql if no database in URL", () => {
    const a = new MySQLAdapter("mysql://root@localhost", 5, 10_000);
    expect(a.defaultSchema).toBe("mysql");
  });

  // === execute ===

  const CONTROL = /^(USE|SET SESSION|START TRANSACTION|ROLLBACK|COMMIT)/;
  function respondWith(rows: unknown[], fields: unknown[]) {
    mockConn.query.mockImplementation(async (sql: string) => (CONTROL.test(sql) ? [[], []] : [rows, fields]));
  }
  const issued = () => mockConn.query.mock.calls.map((c) => c[0]);

  it("execute runs USE, timeout and the query inside a read-only transaction", async () => {
    respondWith([{ id: 1, name: "Alice" }], [{ name: "id" }, { name: "name" }]);

    const result = await adapter.execute("SELECT * FROM users", "mydb");
    expect(issued()).toEqual([
      "USE `mydb`",
      "SET SESSION max_execution_time = 10000",
      "START TRANSACTION READ ONLY",
      "SELECT * FROM users",
      "ROLLBACK",
    ]);
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([{ id: 1, name: "Alice" }]);
    expect(result.rowCount).toBe(1);
    expect(mockConn.release).toHaveBeenCalled();
  });

  it("execute without schema skips USE", async () => {
    respondWith([{ n: 1 }], [{ name: "n" }]);
    await adapter.execute("SELECT 1 AS n");
    expect(issued()).not.toContain("USE `mydb`");
    expect(issued()[0]).toBe("SET SESSION max_execution_time = 10000");
  });

  it("execute keeps going when max_execution_time is unsupported (MariaDB)", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SET SESSION")) throw new Error("Unknown system variable 'max_execution_time'");
      return CONTROL.test(sql) ? [[], []] : [[{ n: 1 }], [{ name: "n" }]];
    });
    const result = await adapter.execute("SELECT 1 AS n");
    expect(result.rowCount).toBe(1);
  });

  it("execute rolls back, releases and wraps errors", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (CONTROL.test(sql)) return [[], []];
      throw new Error("Cannot execute statement in a READ ONLY transaction.");
    });
    await expect(adapter.execute("INSERT INTO t VALUES (1)", "mydb")).rejects.toThrow(DatabaseError);
    expect(issued().at(-1)).toBe("ROLLBACK");
    expect(mockConn.release).toHaveBeenCalled();
  });

  it("execute commits when readOnly is false", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1", undefined, { readOnly: false, timeoutMs: 500 });
    expect(issued()).toEqual(["SET SESSION max_execution_time = 500", "START TRANSACTION", "SELECT 1", "COMMIT"]);
  });

  // === rawQuery ===

  it("rawQuery executes parameterized query", async () => {
    mockPool.query.mockResolvedValue([[{ count: 5 }]]);

    const rows = await adapter.rawQuery("SELECT COUNT(*) FROM users WHERE id = ?", [1]);
    expect(rows).toEqual([{ count: 5 }]);
  });

  // === getColumns ===

  it("getColumns returns structured column info", async () => {
    mockPool.query.mockResolvedValue([[
      { TABLE_NAME: "users", COLUMN_NAME: "id", DATA_TYPE: "bigint" },
      { TABLE_NAME: "users", COLUMN_NAME: "name", DATA_TYPE: "varchar" },
    ]]);

    const cols = await adapter.getColumns("mydb");
    expect(cols).toEqual([
      { tableName: "users", columnName: "id", dataType: "bigint" },
      { tableName: "users", columnName: "name", dataType: "varchar" },
    ]);
  });

  // === listSchemas ===

  it("listSchemas returns non-system databases", async () => {
    mockPool.query.mockResolvedValue([[
      { Database: "mydb" },
      { Database: "information_schema" },
      { Database: "mysql" },
      { Database: "other" },
    ]]);

    const schemas = await adapter.listSchemas();
    expect(schemas).toEqual(["mydb", "other"]);
  });

  // === listTables ===

  it("listTables returns table names", async () => {
    mockPool.query.mockResolvedValue([[
      { TABLE_NAME: "users" },
      { TABLE_NAME: "orders" },
    ]]);

    const tables = await adapter.listTables("mydb");
    expect(tables).toEqual(["users", "orders"]);
  });

  // === close ===

  it("close ends the pool", async () => {
    // Trigger pool creation
    respondWith([], []);
    await adapter.execute("SELECT 1");

    await adapter.close();
    expect(mockPool.end).toHaveBeenCalled();
  });

  it("close is safe when pool not created", async () => {
    const fresh = new MySQLAdapter("mysql://localhost/test");
    await fresh.close(); // Should not throw
  });
});
