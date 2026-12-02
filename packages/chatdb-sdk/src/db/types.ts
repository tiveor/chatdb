import type { DatabaseDialect } from "../types.js";

export interface QueryResultRaw {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
}

export interface TableColumnInfo {
  tableName: string;
  columnName: string;
  dataType: string;
}

export interface ExecuteOptions {
  /** Run inside a read-only transaction. Default: true */
  readOnly?: boolean;
  /** Statement timeout in milliseconds. Default: the adapter's configured timeout. */
  timeoutMs?: number;
}

export interface ColumnDescription {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
}

export interface ForeignKeyDescription {
  column: string;
  referencesTable: string;
  referencesColumn: string;
}

export interface TableDescription {
  table: string;
  schema: string;
  columns: ColumnDescription[];
  primaryKey: string[];
  foreignKeys: ForeignKeyDescription[];
}

export interface DatabaseAdapter {
  readonly dialect: DatabaseDialect;
  readonly defaultSchema: string;

  execute(sql: string, schema?: string, options?: ExecuteOptions): Promise<QueryResultRaw>;
  rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  getSchemaText(schemaName?: string): Promise<string>;
  listSchemas(): Promise<string[]>;
  listTables(schemaName?: string): Promise<string[]>;
  getColumns(schemaName?: string): Promise<TableColumnInfo[]>;
  describeTable(table: string, schemaName?: string): Promise<TableDescription>;
  /** Cheap row-count estimates keyed by table name; tables without an estimate are omitted. */
  estimateRowCounts(schemaName?: string): Promise<Record<string, number>>;
  close(): Promise<void>;
}
