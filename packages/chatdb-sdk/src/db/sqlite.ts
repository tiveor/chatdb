import type { DatabaseDialect } from "../types.js";
import { DatabaseError } from "../utils/errors.js";
import { BaseDatabaseAdapter } from "./base.js";
import { openSqlite, type SqliteConnection, type SqliteDriverName } from "./sqlite-driver.js";
import type { ExecuteOptions, QueryResultRaw, TableColumnInfo, TableDescription } from "./types.js";

export class SQLiteAdapter extends BaseDatabaseAdapter {
  readonly dialect: DatabaseDialect = "sqlite";
  readonly defaultSchema = "main";
  private conn: SqliteConnection | null = null;

  constructor(
    private filePath: string,
    private driver?: SqliteDriverName,
  ) {
    super();
  }

  private async getConn(): Promise<SqliteConnection> {
    if (!this.conn) {
      try {
        // Always read-only: SQLite has no per-statement read-only transaction, so the
        // connection itself is the barrier. allowWrites does not apply to SQLite.
        this.conn = await openSqlite(this.filePath, { readOnly: true, driver: this.driver });
      } catch (err: any) {
        throw new DatabaseError(err.message, this.dialect);
      }
    }
    return this.conn;
  }

  async execute(sql: string, _schema?: string, _options?: ExecuteOptions): Promise<QueryResultRaw> {
    const conn = await this.getConn();
    try {
      const stmt = conn.prepare(sql);
      // The read-only handle still lets some statements through: VACUUM INTO writes a new
      // file, ATTACH persists on the cached connection, and CREATE TEMP or PRAGMA
      // assignments change session state. None of them return rows, so only allow
      // statements that do.
      if (!stmt.returnsRows()) {
        throw new Error("Only statements that return rows are allowed");
      }
      const rows = stmt.all();
      const columns = rows.length > 0 ? Object.keys(rows[0]) : stmt.columnNames();
      return { columns, rows, rowCount: rows.length };
    } catch (err: any) {
      throw new DatabaseError(err.message, this.dialect);
    }
  }

  // Temporary stub; implemented in a later task.
  async describeTable(table: string, schemaName = "main"): Promise<TableDescription> {
    throw new DatabaseError(`describeTable not implemented (${schemaName}.${table})`, this.dialect);
  }

  async rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const conn = await this.getConn();
    const stmt = conn.prepare(sql);
    return (params ? stmt.all(...params) : stmt.all()) as T[];
  }

  async getColumns(): Promise<TableColumnInfo[]> {
    const tables = await this.listTables();
    const result: TableColumnInfo[] = [];

    for (const tableName of tables) {
      const columns = await this.rawQuery<{
        name: string;
        type: string;
      }>(`PRAGMA table_info("${tableName.replace(/"/g, '""')}")`);

      for (const col of columns) {
        result.push({
          tableName,
          columnName: col.name,
          dataType: col.type || "TEXT",
        });
      }
    }

    return result;
  }

  async listSchemas(): Promise<string[]> {
    return ["main"];
  }

  async listTables(): Promise<string[]> {
    const rows = await this.rawQuery<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    );
    return rows.map((r) => r.name);
  }

  async close(): Promise<void> {
    if (this.conn) {
      this.conn.close();
      this.conn = null;
    }
  }
}
