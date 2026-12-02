import type { DatabaseDialect } from "../types.js";
import { DatabaseError } from "../utils/errors.js";
import type {
  DatabaseAdapter,
  ExecuteOptions,
  QueryResultRaw,
  TableColumnInfo,
  TableDescription,
} from "./types.js";

/** Quote an identifier for the given dialect. */
export function quoteIdent(dialect: DatabaseDialect, name: string): string {
  return dialect === "mysql"
    ? "`" + name.replace(/`/g, "``") + "`"
    : '"' + name.replace(/"/g, '""') + '"';
}

export abstract class BaseDatabaseAdapter implements DatabaseAdapter {
  abstract readonly dialect: DatabaseDialect;
  abstract readonly defaultSchema: string;

  abstract execute(sql: string, schema?: string, options?: ExecuteOptions): Promise<QueryResultRaw>;
  abstract rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  abstract getColumns(schemaName?: string): Promise<TableColumnInfo[]>;
  abstract listSchemas(): Promise<string[]>;
  abstract listTables(schemaName?: string): Promise<string[]>;
  abstract describeTable(table: string, schemaName?: string): Promise<TableDescription>;
  abstract close(): Promise<void>;

  async estimateRowCounts(_schemaName?: string): Promise<Record<string, number>> {
    return {};
  }

  /**
   * Match a user-supplied table name against the real table list (exact, then case-insensitive).
   * The returned name is safe to quote into SQL because it came from the catalog.
   */
  protected async resolveTableName(table: string, schemaName: string): Promise<string> {
    const tables = await this.listTables(schemaName);
    const match =
      tables.find((t) => t === table) ??
      tables.find((t) => t.toLowerCase() === table.toLowerCase());
    if (!match) {
      const shown = tables.slice(0, 50).join(", ");
      throw new DatabaseError(
        `Table "${table}" not found in schema "${schemaName}". Available tables: ${shown || "(none)"}`,
        this.dialect,
      );
    }
    return match;
  }

  /** Compact schema format for LLM consumption: "users(id bigint, name varchar)" */
  async getSchemaText(schemaName?: string): Promise<string> {
    const columns = await this.getColumns(schemaName ?? this.defaultSchema);
    const tables = new Map<string, TableColumnInfo[]>();
    for (const col of columns) {
      const list = tables.get(col.tableName) ?? [];
      list.push(col);
      tables.set(col.tableName, list);
    }
    const lines: string[] = [];
    for (const [table, cols] of tables) {
      const colStr = cols.map((c) => `${c.columnName} ${c.dataType}`).join(", ");
      lines.push(`${table}(${colStr})`);
    }
    return lines.join("\n");
  }
}
