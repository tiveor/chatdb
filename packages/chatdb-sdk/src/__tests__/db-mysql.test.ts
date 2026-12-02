import { describe, it, expect, vi, beforeEach } from "vitest";
import { DatabaseError } from "../utils/errors.js";

const mockConn = {
  query: vi.fn(),
  release: vi.fn(),
  destroy: vi.fn(),
};
const mockPool = {
  query: vi.fn(),
  end: vi.fn(),
  getConnection: vi.fn().mockResolvedValue(mockConn),
};

const createPool = vi.fn().mockImplementation(() => mockPool);
vi.mock("mysql2/promise", () => ({
  default: { createPool },
}));

const { MySQLAdapter } = await import("../db/mysql.js");

function sqlError(message: string, errno: number): Error {
  return Object.assign(new Error(message), { errno });
}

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
      "SET SESSION TRANSACTION READ ONLY",
      "START TRANSACTION READ ONLY",
      "SELECT * FROM users",
      "ROLLBACK",
      "SET SESSION TRANSACTION READ WRITE",
      "SET SESSION max_execution_time = 0",
    ]);
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([{ id: 1, name: "Alice" }]);
    expect(result.rowCount).toBe(1);
    expect(mockConn.release).toHaveBeenCalled();
  });

  it("creates the pool with multipleStatements disabled", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1");
    expect(createPool).toHaveBeenCalledWith(expect.objectContaining({ multipleStatements: false }));
  });

  it("execute makes the session read-only so DDL's implicit commit cannot escape", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1");
    const calls = issued();
    expect(calls.indexOf("SET SESSION TRANSACTION READ ONLY")).toBeLessThan(calls.indexOf("START TRANSACTION READ ONLY"));
    expect(calls.indexOf("SET SESSION TRANSACTION READ ONLY")).toBeGreaterThanOrEqual(0);
  });

  it("execute quotes the database name instead of stripping characters", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1", "my app");
    expect(issued()[0]).toBe("USE `my app`");
  });

  it("execute switches back to the URL's database before releasing the connection", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1", "other");
    expect(issued()[0]).toBe("USE `other`");
    expect(issued().at(-1)).toBe("USE `mydb`");
    expect(mockConn.release).toHaveBeenCalled();
    expect(mockConn.destroy).not.toHaveBeenCalled();
  });

  it("execute destroys the connection after USE when the URL names no database", async () => {
    const noDb = new MySQLAdapter("mysql://root@localhost", 5, 10_000);
    respondWith([], []);
    await noDb.execute("SELECT 1", "other");
    expect(mockConn.destroy).toHaveBeenCalled();
    expect(mockConn.release).not.toHaveBeenCalled();
  });

  it("execute keeps an injection attempt inside the quoted identifier", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1", "my`; DROP TABLE x; --");
    expect(issued()[0]).toBe("USE `my``; DROP TABLE x; --`");
  });

  it("execute without schema skips USE", async () => {
    respondWith([{ n: 1 }], [{ name: "n" }]);
    await adapter.execute("SELECT 1 AS n");
    expect(issued()).not.toContain("USE `mydb`");
    expect(issued()[0]).toBe("SET SESSION max_execution_time = 10000");
  });

  it("execute falls back to max_statement_time when max_execution_time is unknown (MariaDB)", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SET SESSION max_execution_time")) {
        throw sqlError("Unknown system variable 'max_execution_time'", 1193);
      }
      return CONTROL.test(sql) ? [[], []] : [[{ n: 1 }], [{ name: "n" }]];
    });
    const result = await adapter.execute("SELECT 1 AS n", undefined, { timeoutMs: 2500 });
    expect(result.rowCount).toBe(1);
    expect(issued()).toContain("SET SESSION max_statement_time = 2.500");
  });

  it("execute rethrows timeout errors other than unknown variable", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SET SESSION max_execution_time")) throw sqlError("Lost connection to server", 2013);
      return CONTROL.test(sql) ? [[], []] : [[{ n: 1 }], [{ name: "n" }]];
    });
    await expect(adapter.execute("SELECT 1 AS n")).rejects.toThrow("Lost connection");
    expect(issued()).not.toContain("SELECT 1 AS n");
  });

  it("execute destroys the connection when ROLLBACK fails", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (sql === "ROLLBACK") throw new Error("connection lost");
      if (CONTROL.test(sql)) return [[], []];
      throw new Error("boom");
    });
    await expect(adapter.execute("SELECT 1")).rejects.toThrow("boom");
    expect(mockConn.destroy).toHaveBeenCalled();
    expect(mockConn.release).not.toHaveBeenCalled();
  });

  it("execute rolls back, releases and wraps errors", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (CONTROL.test(sql)) return [[], []];
      throw new Error("Cannot execute statement in a READ ONLY transaction.");
    });
    await expect(adapter.execute("INSERT INTO t VALUES (1)", "mydb")).rejects.toThrow(DatabaseError);
    expect(issued().slice(-3)).toEqual([
      "ROLLBACK",
      "SET SESSION TRANSACTION READ WRITE",
      "SET SESSION max_execution_time = 0",
    ]);
    expect(mockConn.release).toHaveBeenCalled();
    expect(mockConn.destroy).not.toHaveBeenCalled();
  });

  it("execute resets max_statement_time on MariaDB before releasing", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SET SESSION max_execution_time")) {
        throw sqlError("Unknown system variable 'max_execution_time'", 1193);
      }
      return CONTROL.test(sql) ? [[], []] : [[{ n: 1 }], [{ name: "n" }]];
    });
    await adapter.execute("SELECT 1 AS n");
    expect(issued().slice(-2)).toEqual([
      "SET SESSION TRANSACTION READ WRITE",
      "SET SESSION max_statement_time = 0",
    ]);
    expect(mockConn.release).toHaveBeenCalled();
  });

  it("execute destroys the connection when the session reset fails", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      // A read-only execute only issues READ WRITE as part of the reset.
      if (sql === "SET SESSION TRANSACTION READ WRITE") throw new Error("connection lost");
      return CONTROL.test(sql) ? [[], []] : [[{ n: 1 }], [{ name: "n" }]];
    });
    const result = await adapter.execute("SELECT 1 AS n");
    expect(result.rowCount).toBe(1);
    expect(mockConn.destroy).toHaveBeenCalled();
    expect(mockConn.release).not.toHaveBeenCalled();
  });

  it("execute destroys the connection when the timeout reset fails", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (sql === "SET SESSION max_execution_time = 0") throw new Error("connection lost");
      return CONTROL.test(sql) ? [[], []] : [[{ n: 1 }], [{ name: "n" }]];
    });
    await adapter.execute("SELECT 1 AS n");
    expect(mockConn.destroy).toHaveBeenCalled();
    expect(mockConn.release).not.toHaveBeenCalled();
  });

  it("execute commits when readOnly is false", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1", undefined, { readOnly: false, timeoutMs: 500 });
    expect(issued()).toEqual([
      "SET SESSION max_execution_time = 500",
      "SET SESSION TRANSACTION READ WRITE",
      "START TRANSACTION",
      "SELECT 1",
      "COMMIT",
      "SET SESSION TRANSACTION READ WRITE",
      "SET SESSION max_execution_time = 0",
    ]);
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
