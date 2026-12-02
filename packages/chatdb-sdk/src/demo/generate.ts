import { existsSync, rmSync } from "node:fs";
import { openSqlite, type SqliteDriverName } from "../db/sqlite-driver.js";

/** Bump when the generated data changes, so cached files are regenerated. */
export const DEMO_VERSION = 1;

export const DEMO_TABLES = [
  "categories", "products", "customers", "orders", "order_items", "reviews", "refunds", "web_events",
] as const;

const DAY = 86_400_000;
const START = Date.UTC(2024, 10, 1); // 2024-11-01
const DAYS = 730; // through 2026-10-31
const LAUNCH_COLD_BREW = Date.UTC(2025, 8, 1);
const OUTAGE_START = Date.UTC(2026, 2, 1);
const OUTAGE_END = Date.UTC(2026, 3, 1);
const PAID_SOCIAL_CHURN_FROM = Date.UTC(2025, 5, 1);

const SCHEMA = `
CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  launched_on TEXT NOT NULL
);
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  region TEXT NOT NULL,
  acquisition_channel TEXT NOT NULL,
  signed_up_on TEXT NOT NULL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  ordered_at TEXT NOT NULL,
  status TEXT NOT NULL,
  region TEXT NOT NULL,
  total_cents INTEGER NOT NULL
);
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL
);
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  rating INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE refunds (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  amount_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE web_events (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id),
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
`;

const CATEGORIES = ["Coffee Beans", "Brewing Gear", "Accessories", "Subscriptions"];

// [name, category id, price in cents, launch date (ms), popularity weight]
const PRODUCTS: Array<[string, number, number, number, number]> = [
  ["House Blend 1kg", 1, 2400, START, 10],
  ["Ethiopia Yirgacheffe 500g", 1, 1900, START, 6],
  ["Colombia Huila 500g", 1, 1700, START, 6],
  ["Decaf Swiss Water 500g", 1, 1600, START, 3],
  ["Espresso Roast 1kg", 1, 2600, START, 8],
  ["Pour-Over Kettle", 2, 5900, START, 2],
  ["French Press 1L", 2, 3400, START, 3],
  ["Burr Grinder", 2, 12900, START, 1.5],
  ["Cold Brew Kit", 2, 4500, LAUNCH_COLD_BREW, 6],
  ["Ceramic Mug", 3, 1400, START, 4],
  ["Paper Filters (100)", 3, 600, START, 5],
  ["Travel Tumbler", 3, 2900, START, 3],
  ["Monthly Beans Subscription", 4, 2200, START, 4],
];

const FIRST = ["Ada", "Grace", "Alan", "Linus", "Margaret", "Ken", "Barbara", "Dennis", "Frances", "Edsger",
  "Radia", "Guido", "Katherine", "Tim", "Hedy", "John", "Sophie", "Yukihiro", "Anita", "Bjarne"];
const LAST = ["Lovelace", "Hopper", "Turing", "Torvalds", "Hamilton", "Thompson", "Liskov", "Ritchie", "Allen",
  "Dijkstra", "Perlman", "Rossum", "Johnson", "Berners", "Lamarr", "McCarthy", "Wilson", "Matsumoto", "Borg", "Stroustrup"];
const REGIONS: Array<[string, number]> = [["West", 0.3], ["Central", 0.2], ["East", 0.3], ["South", 0.2]];
const CHANNELS: Array<[string, number]> = [["organic", 0.4], ["referral", 0.2], ["paid_social", 0.25], ["email", 0.15]];
const NORMAL_REFUND_REASONS = ["damaged", "wrong_item", "changed_mind"];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ts = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function pickWeighted<T>(rng: () => number, items: Array<[T, number]>): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [item, w] of items) {
    r -= w;
    if (r <= 0) return item;
  }
  return items[items.length - 1][0];
}

interface Customer {
  id: number;
  signup: number; // day index
  region: string;
  channel: string;
  weight: number;
  activeUntil: number; // day index
}

/** Write the "Brewline Coffee Co." demo store to `path` (overwrites). Deterministic. */
export async function generateDemoDatabase(path: string, options: { driver?: SqliteDriverName } = {}): Promise<void> {
  if (existsSync(path)) rmSync(path);
  const rng = mulberry32(42);
  const db = await openSqlite(path, { readOnly: false, driver: options.driver });

  try {
    db.exec(SCHEMA);
    db.exec("BEGIN");

    const insCategory = db.prepare("INSERT INTO categories (id, name) VALUES (?, ?)");
    CATEGORIES.forEach((name, i) => insCategory.run(i + 1, name));

    const insProduct = db.prepare(
      "INSERT INTO products (id, category_id, name, price_cents, launched_on) VALUES (?, ?, ?, ?, ?)",
    );
    PRODUCTS.forEach(([name, cat, price, launch], i) => insProduct.run(i + 1, cat, name, price, date(launch)));

    // Customers sorted by signup day so the eligible set on any day is a prefix.
    const signups = Array.from({ length: 2400 }, () => Math.floor(Math.pow(rng(), 0.85) * (DAYS - 10))).sort(
      (a, b) => a - b,
    );
    const churnFrom = Math.floor((PAID_SOCIAL_CHURN_FROM - START) / DAY);
    const customers: Customer[] = signups.map((signup, i) => {
      const channel = pickWeighted(rng, CHANNELS);
      let activeUntil = Number.POSITIVE_INFINITY;
      if (channel === "paid_social" && signup >= churnFrom) activeUntil = signup + 20 + Math.floor(rng() * 90);
      else if (rng() < 0.15) activeUntil = signup + 60 + Math.floor(rng() * 500);
      return {
        id: i + 1,
        signup,
        region: pickWeighted(rng, REGIONS),
        channel,
        weight: rng() < 0.02 ? 15 : 0.5 + rng(),
        activeUntil,
      };
    });
    const cumulative: number[] = [];
    customers.reduce((sum, c, i) => (cumulative[i] = sum + c.weight), 0);

    const insCustomer = db.prepare(
      "INSERT INTO customers (id, name, email, region, acquisition_channel, signed_up_on) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const c of customers) {
      const first = FIRST[Math.floor(rng() * FIRST.length)];
      const last = LAST[Math.floor(rng() * LAST.length)];
      const email = `${first}.${last}.${c.id}@example.com`.toLowerCase();
      insCustomer.run(c.id, `${first} ${last}`, email, c.region, c.channel, date(START + c.signup * DAY));
    }

    const insOrder = db.prepare(
      "INSERT INTO orders (id, customer_id, ordered_at, status, region, total_cents) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const insItem = db.prepare(
      "INSERT INTO order_items (id, order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?, ?)",
    );
    const insReview = db.prepare(
      "INSERT INTO reviews (id, product_id, customer_id, rating, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    const insRefund = db.prepare(
      "INSERT INTO refunds (id, order_id, amount_cents, reason, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    const insEvent = db.prepare(
      "INSERT INTO web_events (id, customer_id, event_type, occurred_at) VALUES (?, ?, ?, ?)",
    );

    const end = START + DAYS * DAY;
    let orderId = 0;
    let itemId = 0;
    let reviewId = 0;
    let refundId = 0;
    let eventId = 0;
    let eligible = 0;

    const pickCustomer = (): Customer => {
      const r = rng() * cumulative[eligible - 1];
      let lo = 0;
      let hi = eligible - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return customers[lo];
    };

    for (let d = 0; d < DAYS; d++) {
      const dayStart = START + d * DAY;
      while (eligible < customers.length && customers[eligible].signup <= d) eligible++;
      if (eligible === 0) continue;

      const month = new Date(dayStart).getUTCMonth();
      const weekday = new Date(dayStart).getUTCDay();
      const season = month === 10 ? 1.35 : month === 11 ? 1.7 : month === 0 ? 0.85 : 1;
      const weekend = weekday === 0 || weekday === 6 ? 1.15 : 1;
      const rate = 10 * (1 + (0.5 * d) / DAYS) * season * weekend;
      const count = Math.floor(rate + rng());
      const inOutage = dayStart >= OUTAGE_START && dayStart < OUTAGE_END;

      for (let k = 0; k < count; k++) {
        let customer = pickCustomer();
        for (let retry = 0; retry < 3 && customer.activeUntil < d; retry++) customer = pickCustomer();
        if (customer.activeUntil < d) continue;
        if (inOutage && customer.region === "West" && rng() < 0.6) continue; // lost demand

        const at = dayStart + Math.floor(rng() * DAY);
        const available = PRODUCTS.map((p, i) => [i + 1, p[3] <= at ? p[4] : 0] as [number, number]).filter(
          ([, w]) => w > 0,
        );
        const lines = 1 + Math.floor(Math.pow(rng(), 2) * 4);
        orderId++;
        let total = 0;
        let firstProduct = 0;
        // Buffered so the order row exists before its items (foreign keys are enforced).
        const lineItems: Array<[number, number, number]> = [];
        for (let l = 0; l < lines; l++) {
          const productId = pickWeighted(rng, available);
          const price = PRODUCTS[productId - 1][2];
          const qty = rng() < 0.2 ? 2 : 1;
          total += price * qty;
          if (l === 0) firstProduct = productId;
          lineItems.push([productId, qty, price]);
        }

        let status = "delivered";
        let refundReason: string | null = null;
        if (inOutage && customer.region === "West" && rng() < 0.45) {
          status = "refunded";
          refundReason = "shipping_delay";
        } else if (rng() < 0.03) {
          status = "refunded";
          refundReason = NORMAL_REFUND_REASONS[Math.floor(rng() * NORMAL_REFUND_REASONS.length)];
        } else if (rng() < 0.05) {
          status = "cancelled";
        } else if (end - at < 5 * DAY) {
          status = "shipped";
        }
        insOrder.run(orderId, customer.id, ts(at), status, customer.region, total);
        for (const [productId, qty, price] of lineItems) insItem.run(++itemId, orderId, productId, qty, price);

        if (refundReason) {
          const refundAt = Math.min(at + (3 + Math.floor(rng() * 8)) * DAY, end - 1);
          insRefund.run(++refundId, orderId, total, refundReason, ts(refundAt));
        }

        const reviewChance = refundReason === "shipping_delay" ? 0.5 : status === "delivered" ? 0.15 : 0;
        if (rng() < reviewChance) {
          const rating =
            refundReason === "shipping_delay"
              ? 1 + Math.floor(rng() * 2)
              : firstProduct === 9
                ? 4 + Math.floor(rng() * 2)
                : 3 + Math.floor(rng() * 3);
          insReview.run(++reviewId, firstProduct, customer.id, rating, ts(Math.min(at + 7 * DAY, end - 1)));
        }

        // Sampled funnel events for this order (same day, before the order time).
        for (const type of ["page_view", "add_to_cart", "checkout"]) {
          if (rng() < 0.35) insEvent.run(++eventId, customer.id, type, ts(at - Math.floor(rng() * 3_600_000)));
        }
      }

      // Anonymous browsing and abandoned carts.
      for (let k = 0; k < 6; k++) insEvent.run(++eventId, null, "page_view", ts(dayStart + Math.floor(rng() * DAY)));
      for (let k = 0; k < 3; k++) {
        insEvent.run(++eventId, pickCustomer().id, "add_to_cart", ts(dayStart + Math.floor(rng() * DAY)));
      }
    }

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore: the transaction may not have started.
    }
    throw err;
  } finally {
    db.close();
  }
}
