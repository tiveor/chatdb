import { describe, it, expect, vi } from "vitest";
import { PostgresAdapter } from "../db/postgres.js";
import { MySQLAdapter } from "../db/mysql.js";

describe("PostgresAdapter.describeTable", () => {
  it("maps catalog rows into a TableDescription", async () => {
    const adapter = new PostgresAdapter("postgresql://localhost/test");
    vi.spyOn(adapter, "rawQuery").mockImplementation(async (sql: string) => {
      if (sql.includes("information_schema.tables")) return [{ table_name: "orders" }] as any;
      if (sql.includes("information_schema.columns")) {
        return [
          { name: "id", type: "integer", is_nullable: "NO", column_default: "nextval('orders_id_seq'::regclass)" },
          { name: "customer_id", type: "integer", is_nullable: "NO", column_default: null },
          { name: "note", type: "text", is_nullable: "YES", column_default: null },
        ] as any;
      }
      if (sql.includes("PRIMARY KEY")) return [{ name: "id" }] as any;
      if (sql.includes("pg_constraint")) return [{ column: "customer_id", ref_table: "customers", ref_column: "id" }] as any;
      throw new Error(`unexpected sql: ${sql}`);
    });

    const d = await adapter.describeTable("orders", "public");
    expect(d).toEqual({
      table: "orders",
      schema: "public",
      columns: [
        { name: "id", type: "integer", nullable: false, default: "nextval('orders_id_seq'::regclass)" },
        { name: "customer_id", type: "integer", nullable: false, default: null },
        { name: "note", type: "text", nullable: true, default: null },
      ],
      primaryKey: ["id"],
      foreignKeys: [{ column: "customer_id", referencesTable: "customers", referencesColumn: "id" }],
    });
  });

  it("lists views next to base tables, and keeps row estimates to tables", async () => {
    const adapter = new PostgresAdapter("postgresql://localhost/test");
    const spy = vi.spyOn(adapter, "rawQuery").mockResolvedValue([] as any);
    await adapter.listTables("public");
    await adapter.getColumns("public");
    await adapter.estimateRowCounts("public");
    const [listSql, columnsSql, estimateSql] = spy.mock.calls.map((c) => c[0]);
    expect(listSql).toContain("table_type IN ('BASE TABLE', 'VIEW')");
    expect(columnsSql).toContain("table_type IN ('BASE TABLE', 'VIEW')");
    expect(estimateSql).toContain("relkind IN ('r', 'p')");
  });

  it("returns non-negative row estimates only", async () => {
    const adapter = new PostgresAdapter("postgresql://localhost/test");
    vi.spyOn(adapter, "rawQuery").mockResolvedValue([
      { table_name: "orders", estimate: "1200" },
      { table_name: "never_analyzed", estimate: "-1" },
    ] as any);
    expect(await adapter.estimateRowCounts("public")).toEqual({ orders: 1200 });
  });
});

describe("MySQLAdapter.describeTable", () => {
  it("maps information_schema rows into a TableDescription", async () => {
    const adapter = new MySQLAdapter("mysql://root@localhost/shop");
    vi.spyOn(adapter, "rawQuery").mockImplementation(async (sql: string) => {
      if (sql.includes("information_schema.TABLES")) return [{ TABLE_NAME: "orders" }] as any;
      if (sql.includes("information_schema.COLUMNS")) {
        return [
          { name: "id", type: "int", is_nullable: "NO", column_default: null },
          { name: "customer_id", type: "int", is_nullable: "NO", column_default: null },
        ] as any;
      }
      if (sql.includes("'PRIMARY'")) return [{ name: "id" }] as any;
      if (sql.includes("REFERENCED_TABLE_NAME IS NOT NULL")) {
        return [{ column: "customer_id", ref_table: "customers", ref_column: "id" }] as any;
      }
      throw new Error(`unexpected sql: ${sql}`);
    });

    const d = await adapter.describeTable("orders");
    expect(d.schema).toBe("shop");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "customers", referencesColumn: "id" }]);
    expect(d.columns[0]).toEqual({ name: "id", type: "int", nullable: false, default: null });
  });

  it("maps MariaDB's 'NULL' default of a nullable column to null", async () => {
    const adapter = new MySQLAdapter("mysql://root@localhost/shop");
    vi.spyOn(adapter, "rawQuery").mockImplementation(async (sql: string) => {
      if (sql.includes("information_schema.TABLES")) return [{ TABLE_NAME: "orders" }] as any;
      if (sql.includes("information_schema.COLUMNS")) {
        return [
          { name: "note", type: "varchar(20)", is_nullable: "YES", column_default: "NULL" },
          { name: "status", type: "varchar(20)", is_nullable: "NO", column_default: "'new'" },
          { name: "qty", type: "int(11)", is_nullable: "YES", column_default: "3" },
        ] as any;
      }
      return [] as any;
    });
    const d = await adapter.describeTable("orders");
    expect(d.columns.map((c) => c.default)).toEqual([null, "'new'", "3"]);
  });

  it("lists views next to base tables, and keeps row estimates to tables", async () => {
    const adapter = new MySQLAdapter("mysql://root@localhost/shop");
    const spy = vi.spyOn(adapter, "rawQuery").mockResolvedValue([] as any);
    await adapter.listTables();
    await adapter.estimateRowCounts();
    const [listSql, estimateSql] = spy.mock.calls.map((c) => c[0]);
    expect(listSql).toContain("TABLE_TYPE IN ('BASE TABLE', 'VIEW')");
    expect(estimateSql).toContain("TABLE_TYPE = 'BASE TABLE'");
  });

  it("returns row estimates from information_schema", async () => {
    const adapter = new MySQLAdapter("mysql://root@localhost/shop");
    vi.spyOn(adapter, "rawQuery").mockResolvedValue([{ table_name: "orders", estimate: 42 }] as any);
    expect(await adapter.estimateRowCounts()).toEqual({ orders: 42 });
  });
});
