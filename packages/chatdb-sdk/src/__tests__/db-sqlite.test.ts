import { describe, it, expect, vi, beforeEach } from "vitest";
import { DatabaseError } from "../utils/errors.js";

const mockStmt = {
  all: vi.fn(),
};
const mockDb = {
  prepare: vi.fn().mockReturnValue(mockStmt),
  pragma: vi.fn(),
  close: vi.fn(),
};
const MockDatabase = vi.fn().mockImplementation(() => mockDb);

vi.mock("better-sqlite3", () => ({ default: MockDatabase }));

const { SQLiteAdapter } = await import("../db/sqlite.js");

describe("SQLiteAdapter", () => {
  let adapter: InstanceType<typeof SQLiteAdapter>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.prepare.mockReturnValue(mockStmt);
    MockDatabase.mockImplementation(() => mockDb);
    adapter = new SQLiteAdapter("./test.db");
  });

  it("has correct dialect and default schema", () => {
    expect(adapter.dialect).toBe("sqlite");
    expect(adapter.defaultSchema).toBe("main");
  });

  // execute() runs in a child process with the real driver, which vi.mock cannot reach; its
  // behavior is covered on real files in db-sqlite-real.test.ts. These tests cover the
  // main-thread catalog handle.

  it("opens the catalog handle in readonly mode", async () => {
    mockStmt.all.mockReturnValue([]);
    await adapter.rawQuery("SELECT 1");
    expect(MockDatabase).toHaveBeenCalledWith("./test.db", { readonly: true });
  });

  // === rawQuery ===

  it("rawQuery executes with params", async () => {
    mockStmt.all.mockReturnValue([{ count: 5 }]);

    const rows = await adapter.rawQuery("SELECT COUNT(*) FROM users WHERE id = ?", [1]);
    expect(rows).toEqual([{ count: 5 }]);
    expect(mockStmt.all).toHaveBeenCalledWith(1);
  });

  it("rawQuery executes without params", async () => {
    mockStmt.all.mockReturnValue([{ n: 1 }]);

    const rows = await adapter.rawQuery("SELECT 1 AS n");
    expect(rows).toEqual([{ n: 1 }]);
    expect(mockStmt.all).toHaveBeenCalledWith();
  });

  // === listSchemas ===

  it("listSchemas always returns ['main']", async () => {
    const schemas = await adapter.listSchemas();
    expect(schemas).toEqual(["main"]);
  });

  // === listTables ===

  it("listTables returns non-system tables and views", async () => {
    mockStmt.all.mockReturnValue([{ name: "users" }, { name: "orders" }]);

    const tables = await adapter.listTables();
    expect(tables).toEqual(["users", "orders"]);
    expect(mockDb.prepare).toHaveBeenCalledWith(expect.stringContaining("type IN ('table', 'view')"));
  });

  it("listTables accepts main and rejects any other schema without querying", async () => {
    mockStmt.all.mockReturnValue([]);
    await expect(adapter.listTables("main")).resolves.toEqual([]);
    mockDb.prepare.mockClear();
    await expect(adapter.listTables("nope")).rejects.toThrow(DatabaseError);
    await expect(adapter.listTables("nope")).rejects.toThrow('SQLite only has the "main" schema');
    expect(mockDb.prepare).not.toHaveBeenCalled();
  });

  // === getColumns ===

  it("getColumns queries PRAGMA table_info for each table", async () => {
    mockStmt.all
      .mockReturnValueOnce([{ name: "users" }]) // listTables
      .mockReturnValueOnce([
        { name: "id", type: "INTEGER" },
        { name: "name", type: "TEXT" },
      ]); // PRAGMA table_info

    const cols = await adapter.getColumns();
    expect(cols).toEqual([
      { tableName: "users", columnName: "id", dataType: "INTEGER" },
      { tableName: "users", columnName: "name", dataType: "TEXT" },
    ]);
  });

  it("getColumns defaults empty type to TEXT", async () => {
    mockStmt.all
      .mockReturnValueOnce([{ name: "t" }])
      .mockReturnValueOnce([{ name: "col", type: "" }]);

    const cols = await adapter.getColumns();
    expect(cols[0].dataType).toBe("TEXT");
  });

  // === close ===

  it("close closes the catalog handle", async () => {
    mockStmt.all.mockReturnValue([]);
    await adapter.rawQuery("SELECT 1");

    await adapter.close();
    expect(mockDb.close).toHaveBeenCalled();
  });

  it("close is safe when db not opened", async () => {
    const fresh = new SQLiteAdapter("./fresh.db");
    await fresh.close(); // Should not throw
  });

  // === getSchemaText (inherited) ===

  it("getSchemaText returns compact format", async () => {
    mockStmt.all
      .mockReturnValueOnce([{ name: "users" }]) // listTables
      .mockReturnValueOnce([
        { name: "id", type: "INTEGER" },
        { name: "name", type: "TEXT" },
      ]); // PRAGMA table_info

    const text = await adapter.getSchemaText();
    expect(text).toBe("users(id INTEGER, name TEXT)");
  });
});
