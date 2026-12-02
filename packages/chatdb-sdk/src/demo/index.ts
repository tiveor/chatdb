import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEMO_VERSION, generateDemoDatabase } from "./generate.js";

export { DEMO_VERSION, DEMO_TABLES, generateDemoDatabase } from "./generate.js";

function cacheDir(): string {
  if (process.env.CHATDB_CACHE_DIR) return process.env.CHATDB_CACHE_DIR;
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "chatdb");
}

/** Return the path of the demo database, generating it on first use. */
export async function ensureDemoDatabase(): Promise<string> {
  const dir = cacheDir();
  const file = join(dir, `demo-v${DEMO_VERSION}.sqlite`);
  if (existsSync(file)) return file;

  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await generateDemoDatabase(tmp);
    renameSync(tmp, file); // atomic: concurrent starts never see a half-written file
  } finally {
    if (existsSync(tmp)) rmSync(tmp);
  }
  return file;
}
