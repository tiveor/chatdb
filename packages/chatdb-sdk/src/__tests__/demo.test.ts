import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDemoDatabase, DEMO_TABLES } from "../demo/generate.js";
import { ensureDemoDatabase } from "../demo/index.js";
import { openSqlite, type SqliteConnection } from "../db/sqlite-driver.js";

let dir: string;
let fileA: string;
let db: SqliteConnection;
let generationMs: number;

const one = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params)[0] as Record<string, number>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "chatdb-demo-"));
  fileA = join(dir, "a.sqlite");
  const t0 = Date.now();
  await generateDemoDatabase(fileA);
  generationMs = Date.now() - t0;
  db = await openSqlite(fileA, { readOnly: true });
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function digest(file: string): Promise<string> {
  const conn = await openSqlite(file, { readOnly: true });
  const hash = createHash("sha256");
  for (const t of DEMO_TABLES) hash.update(JSON.stringify(conn.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
  conn.close();
  return hash.digest("hex");
}

describe("demo database", () => {
  it("is deterministic", async () => {
    const fileB = join(dir, "b.sqlite");
    await generateDemoDatabase(fileB);
    expect(await digest(fileB)).toBe(await digest(fileA));
  });

  it("is small and fast to generate", () => {
    expect(statSync(fileA).size).toBeLessThan(3 * 1024 * 1024);
    expect(generationMs).toBeLessThan(5000);
  });

  it("has all tables populated", () => {
    for (const t of DEMO_TABLES) expect(one(`SELECT COUNT(*) AS n FROM ${t}`).n).toBeGreaterThan(0);
  });

  const netRevenue = (from: string, to: string) =>
    one(
      `SELECT COALESCE(SUM(total_cents), 0) AS cents FROM orders
       WHERE status IN ('delivered', 'shipped') AND ordered_at >= ? AND ordered_at < ?`,
      from,
      to,
    ).cents;

  it("shows a revenue dip in March 2026 versus February and April", () => {
    const feb = netRevenue("2026-02-01", "2026-03-01");
    const mar = netRevenue("2026-03-01", "2026-04-01");
    const apr = netRevenue("2026-04-01", "2026-05-01");
    expect(mar).toBeLessThan(feb);
    expect(mar).toBeLessThan(apr);
  });

  it("shows a West refund spike for shipping delays in March 2026", () => {
    const march = one(
      `SELECT COUNT(*) AS n FROM refunds r JOIN orders o ON o.id = r.order_id
       WHERE r.reason = 'shipping_delay' AND o.region = 'West' AND o.ordered_at >= '2026-03-01' AND o.ordered_at < '2026-04-01'`,
    ).n;
    const february = one(
      `SELECT COUNT(*) AS n FROM refunds r JOIN orders o ON o.id = r.order_id
       WHERE r.reason = 'shipping_delay' AND o.ordered_at >= '2026-02-01' AND o.ordered_at < '2026-03-01'`,
    ).n;
    // About 400 March orders, ~30% West, 40% kept during the outage, 45% of those refunded, so ~20 expected.
    expect(march).toBeGreaterThan(10);
    expect(february).toBe(0);
  });

  it("never sells the Cold Brew Kit before its launch", () => {
    const early = one(
      `SELECT COUNT(*) AS n FROM order_items i JOIN orders o ON o.id = i.order_id JOIN products p ON p.id = i.product_id
       WHERE p.name = 'Cold Brew Kit' AND o.ordered_at < '2025-09-01'`,
    ).n;
    const after = one(
      `SELECT COUNT(*) AS n FROM order_items i JOIN orders o ON o.id = i.order_id JOIN products p ON p.id = i.product_id
       WHERE p.name = 'Cold Brew Kit' AND o.ordered_at >= '2025-09-01'`,
    ).n;
    expect(early).toBe(0);
    expect(after).toBeGreaterThan(100);
  });

  it("peaks in Q4", () => {
    expect(netRevenue("2025-10-01", "2026-01-01")).toBeGreaterThan(netRevenue("2025-07-01", "2025-10-01"));
  });

  it("retains recent paid_social customers worse than organic ones", () => {
    const repeatRate = (channel: string) =>
      one(
        `SELECT AVG(n > 1) * 1.0 AS rate FROM (
           SELECT c.id, COUNT(o.id) AS n FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
           WHERE c.acquisition_channel = ? AND c.signed_up_on BETWEEN '2025-06-01' AND '2026-03-01'
           GROUP BY c.id)`,
        channel,
      ).rate;
    expect(repeatRate("paid_social")).toBeLessThan(repeatRate("organic") * 0.6);
  });

  it("ensureDemoDatabase caches the file in CHATDB_CACHE_DIR", async () => {
    const cache = join(dir, "cache");
    process.env.CHATDB_CACHE_DIR = cache;
    try {
      const path = await ensureDemoDatabase();
      expect(path).toBe(join(cache, "demo-v1.sqlite"));
      expect(existsSync(path)).toBe(true);
      const mtime = statSync(path).mtimeMs;
      expect(await ensureDemoDatabase()).toBe(path);
      expect(statSync(path).mtimeMs).toBe(mtime);
    } finally {
      delete process.env.CHATDB_CACHE_DIR;
    }
  });
});
