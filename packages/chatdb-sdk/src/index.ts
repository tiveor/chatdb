// Main class
export { ChatDB } from "./chatdb.js";

// Types
export type {
  ChatDBConfig,
  ChatDBResult,
  ChatMessage,
  QueryResult,
  ChartType,
  DatabaseDialect,
  LLMProviderType,
  LLMProviderConfig,
  DatabaseConfig,
  DebugInfo,
} from "./types.js";

// LLM Providers
export type { LLMProvider, LLMMessage, LLMGenerateOptions, LLMGenerateResult } from "./llm/types.js";
export { OpenAICompatibleProvider } from "./llm/openai-compatible.js";
export { OpenAIProvider } from "./llm/openai.js";
export { AnthropicProvider } from "./llm/anthropic.js";

// Database Adapters
export type {
  DatabaseAdapter,
  QueryResultRaw,
  TableColumnInfo,
  ExecuteOptions,
  TableDescription,
  ColumnDescription,
  ForeignKeyDescription,
} from "./db/types.js";
export { PostgresAdapter } from "./db/postgres.js";
export { MySQLAdapter } from "./db/mysql.js";
export { SQLiteAdapter } from "./db/sqlite.js";
export type { SqliteDriverName } from "./db/sqlite-driver.js";
export { resolveDatabaseAdapter } from "./db/registry.js";
export { quoteIdent } from "./db/base.js";

// Guard (reusable standalone)
export {
  validateSQL,
  ensureLimit,
  maskSql,
  stripComments,
  prepareReadOnlySql,
  type GuardOptions,
  type PrepareOptions,
} from "./guard/sql-guard.js";

// Demo data
export { ensureDemoDatabase, generateDemoDatabase } from "./demo/index.js";

// Version
export { VERSION } from "./version.js";

// Errors
export {
  ChatDBError,
  ValidationError,
  LLMError,
  DatabaseError,
  ContextOverflowError,
} from "./utils/errors.js";
