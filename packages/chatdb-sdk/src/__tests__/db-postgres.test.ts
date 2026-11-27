import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DatabaseError } from "../utils/errors.js";

// Mock the pg module
const mockClient = {
  query: vi.fn(),
  release: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
};
const mockPool = {
  connect: vi.fn().mockResolvedValue(mockClient),
  query: vi.fn(),
  end: vi.fn(),
};

vi.mock("pg", () => ({
  default: {
    Pool: vi.fn().mockImplementation(() => mockPool),
  },
}));

const { PostgresAdapter } = await import("../db/postgres.js");

describe("PostgresAdapter", () => {
  let adapter: InstanceType<typeof PostgresAdapter>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockClient.query.mockReset();
    mockPool.connect.mockResolvedValue(mockClient);
    adapter = new PostgresAdapter("postgresql://localhost/test", 5, 10_000);
  });

  it("has correct dialect and default schema", () => {
    expect(adapter.dialect).toBe("postgresql");
    expect(adapter.defaultSchema).toBe("public");
  });

  // === execute ===

  const CONTROL = /^(BEGIN|SET LOCAL|ROLLBACK|COMMIT|SELECT 1 FROM pg_namespace)/;
  const SCHEMA_CHECK = "SELECT 1 FROM pg_namespace WHERE nspname = $1";
  // Control statements succeed; the schema check finds the schema.
  const CONTROL_OK = { fields: [], rows: [{ "?column?": 1 }], rowCount: 1 };
  // The user query is issued as a config object ({ text, queryMode }); control statements as strings.
  const textOf = (q: unknown) => (typeof q === "string" ? q : (q as { text: string }).text);
  function respondWith(result: unknown) {
    mockClient.query.mockImplementation(async (q: unknown) => (CONTROL.test(textOf(q)) ? CONTROL_OK : result));
  }
  const issued = () => mockClient.query.mock.calls.map((c) => textOf(c[0]));

  it("execute runs the query inside a read-only transaction", async () => {
    respondWith({ fields: [{ name: "id" }, { name: "name" }], rows: [{ id: 1, name: "Alice" }], rowCount: 1 });

    const result = await adapter.execute("SELECT * FROM users", "public");
    expect(issued()).toEqual([
      "BEGIN READ ONLY",
      "SET LOCAL statement_timeout = 10000",
      SCHEMA_CHECK,
      'SET LOCAL search_path TO "public"',
      "SELECT * FROM users",
      "ROLLBACK",
    ]);
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([{ id: 1, name: "Alice" }]);
    expect(result.rowCount).toBe(1);
  });

  it("execute sends the user query with the extended protocol so only one statement runs", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1; COMMIT; INSERT INTO t VALUES (3)");
    const userCall = mockClient.query.mock.calls.find((c) => typeof c[0] !== "string" && c[0].text !== SCHEMA_CHECK);
    expect(userCall?.[0]).toEqual({ text: "SELECT 1; COMMIT; INSERT INTO t VALUES (3)", queryMode: "extended" });
    // Control statements stay plain strings; nothing else is sent as a raw string.
    expect(mockClient.query.mock.calls.filter((c) => typeof c[0] === "string").every((c) => CONTROL.test(c[0]))).toBe(
      true,
    );
  });

  it("execute listens for client errors while checked out and removes the listener after", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1");
    expect(mockClient.on).toHaveBeenCalledWith("error", expect.any(Function));
    const handler = mockClient.on.mock.calls[0][1];
    expect(mockClient.removeListener).toHaveBeenCalledWith("error", handler);
    expect(mockClient.release).toHaveBeenCalledWith();
  });

  it("execute survives a client error event and destroys the broken client", async () => {
    const killed = new Error("terminating connection due to administrator command");
    mockClient.query.mockImplementation(async (q: unknown) => {
      if (CONTROL.test(textOf(q))) return CONTROL_OK;
      // Simulate the backend dying mid-query: the client emits 'error', then the query rejects.
      const handler = mockClient.on.mock.calls.find((c) => c[0] === "error")?.[1];
      handler(killed);
      throw killed;
    });
    await expect(adapter.execute("SELECT pg_sleep(3)")).rejects.toThrow(DatabaseError);
    expect(mockClient.release).toHaveBeenCalledWith(killed);
  });

  it("execute destroys the client when ROLLBACK fails", async () => {
    const rollbackErr = new Error("connection lost");
    mockClient.query.mockImplementation(async (q: unknown) => {
      const text = textOf(q);
      if (text === "ROLLBACK") throw rollbackErr;
      if (CONTROL.test(text)) return CONTROL_OK;
      throw new Error("boom");
    });
    await expect(adapter.execute("SELECT 1")).rejects.toThrow("boom");
    expect(mockClient.release).toHaveBeenCalledWith(rollbackErr);
  });

  it("execute honors a timeout override", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1", "public", { timeoutMs: 250 });
    expect(issued()).toContain("SET LOCAL statement_timeout = 250");
  });

  it("execute commits a writable transaction when readOnly is false", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1", "public", { readOnly: false });
    expect(issued()[0]).toBe("BEGIN");
    expect(issued().at(-1)).toBe("COMMIT");
  });

  it("execute rolls back, releases and wraps errors", async () => {
    mockClient.query.mockImplementation(async (q: unknown) => {
      if (CONTROL.test(textOf(q))) return CONTROL_OK;
      throw new Error("cannot execute INSERT in a read-only transaction");
    });

    await expect(adapter.execute("INSERT INTO t VALUES (1)")).rejects.toThrow(DatabaseError);
    expect(issued().at(-1)).toBe("ROLLBACK");
    // ROLLBACK succeeded, so the client goes back to the pool.
    expect(mockClient.release).toHaveBeenCalledWith();
  });

  it("execute quotes the schema name instead of stripping characters", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1", "my app");
    expect(issued()).toContain('SET LOCAL search_path TO "my app", public');
  });

  it("execute keeps an injection attempt inside the quoted identifier", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1", 'my"; DROP TABLE x; --');
    expect(issued()).toContain('SET LOCAL search_path TO "my""; DROP TABLE x; --", public');
    // The schema check binds the name as a parameter.
    const check = mockClient.query.mock.calls.find((c) => typeof c[0] !== "string" && c[0].text === SCHEMA_CHECK);
    expect(check?.[0].values).toEqual(['my"; DROP TABLE x; --']);
  });

  it("execute rejects a schema that does not exist instead of falling back to public", async () => {
    mockClient.query.mockImplementation(async (q: unknown) => {
      const text = textOf(q);
      if (text === SCHEMA_CHECK) return { fields: [], rows: [], rowCount: 0 };
      if (CONTROL.test(text)) return CONTROL_OK;
      return { fields: [{ name: "id" }], rows: [{ id: 1 }], rowCount: 1 };
    });
    await expect(adapter.execute("SELECT * FROM items", "nope")).rejects.toThrow('Schema "nope" does not exist');
    expect(issued()).not.toContain("SELECT * FROM items");
    expect(issued().at(-1)).toBe("ROLLBACK");
  });

  it("execute defaults schema to public", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1");
    expect(issued()).toContain('SET LOCAL search_path TO "public"');
  });

  it("sets a connect timeout on the pool", async () => {
    const pg: any = await import("pg");
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1");
    expect(pg.default.Pool).toHaveBeenCalledWith(expect.objectContaining({ connectionTimeoutMillis: 10_000 }));
  });

  it("execute handles null rowCount", async () => {
    respondWith({ fields: [], rows: [], rowCount: null });
    const result = await adapter.execute("SELECT 1");
    expect(result.rowCount).toBe(0);
  });

  // === rawQuery ===

  it("rawQuery executes parameterized query", async () => {
    mockPool.query.mockResolvedValue({ rows: [{ count: 42 }] });

    const rows = await adapter.rawQuery("SELECT COUNT(*) FROM users WHERE id = $1", [1]);
    expect(rows).toEqual([{ count: 42 }]);
    expect(mockPool.query).toHaveBeenCalledWith("SELECT COUNT(*) FROM users WHERE id = $1", [1]);
  });

  it("rawQuery works without params", async () => {
    mockPool.query.mockResolvedValue({ rows: [{ n: 1 }] });

    const rows = await adapter.rawQuery("SELECT 1 AS n");
    expect(rows).toEqual([{ n: 1 }]);
  });

  // === getColumns ===

  it("getColumns returns structured column info", async () => {
    mockPool.query.mockResolvedValue({
      rows: [
        { table_name: "users", column_name: "id", data_type: "bigint" },
        { table_name: "users", column_name: "name", data_type: "varchar" },
      ],
    });

    const cols = await adapter.getColumns("public");
    expect(cols).toEqual([
      { tableName: "users", columnName: "id", dataType: "bigint" },
      { tableName: "users", columnName: "name", dataType: "varchar" },
    ]);
  });

  it("getColumns defaults to public schema", async () => {
    mockPool.query.mockResolvedValue({ rows: [] });

    await adapter.getColumns();
    expect(mockPool.query.mock.calls[0][1]).toEqual(["public"]);
  });

  // === listSchemas ===

  it("listSchemas returns schema names", async () => {
    mockPool.query.mockResolvedValue({
      rows: [{ schema_name: "public" }, { schema_name: "analytics" }],
    });

    const schemas = await adapter.listSchemas();
    expect(schemas).toEqual(["public", "analytics"]);
  });

  // === listTables ===

  it("listTables returns table names", async () => {
    mockPool.query.mockResolvedValue({
      rows: [{ table_name: "users" }, { table_name: "orders" }],
    });

    const tables = await adapter.listTables("public");
    expect(tables).toEqual(["users", "orders"]);
  });

  it("listTables defaults to public schema", async () => {
    mockPool.query.mockResolvedValue({ rows: [] });

    await adapter.listTables();
    expect(mockPool.query.mock.calls[0][1]).toEqual(["public"]);
  });

  // === close ===

  it("close ends the pool", async () => {
    // Trigger pool creation by executing a query
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1");

    await adapter.close();
    expect(mockPool.end).toHaveBeenCalled();
  });

  it("close is safe to call when pool not created", async () => {
    const fresh = new PostgresAdapter("pg://localhost/test");
    await fresh.close(); // Should not throw
  });

  // === getSchemaText (inherited from base) ===

  it("getSchemaText returns compact format", async () => {
    mockPool.query.mockResolvedValue({
      rows: [
        { table_name: "users", column_name: "id", data_type: "bigint" },
        { table_name: "users", column_name: "name", data_type: "varchar" },
        { table_name: "orders", column_name: "id", data_type: "bigint" },
      ],
    });

    const text = await adapter.getSchemaText("public");
    expect(text).toBe("users(id bigint, name varchar)\norders(id bigint)");
  });
});
