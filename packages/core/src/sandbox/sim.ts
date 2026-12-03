/**
 * DEVELOPMENT DATA. Simulated market for sandbox retailers.
 *
 * Generates a plausible synthetic price history (flagged synthetic) at seed time and then keeps
 * simulating prices forward in real time (optionally sped up with SIM_SPEED). Nothing here is
 * presented as a real retailer price.
 */
import { all, get, getMeta, run, setMeta, tx } from "../db.ts";
import { ensureRetailer, getListing, upsertListing, upsertProduct } from "../repo.ts";
import { SEASONAL_EVENTS } from "../forecast.ts";
import { runAs } from "../actor.ts";
import { SANDBOX_PRODUCTS, SANDBOX_RETAILERS, sandboxUrl, type SandboxProduct } from "./catalog.ts";

const DAY = 86_400_000;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function charm(dollars: number): number {
  // Round to a retail-looking price ending in .99
  const whole = Math.max(1, Math.round(dollars));
  return whole * 100 - 1;
}

type SimState = {
  regular: number; // cents
  salePrice: number | null;
  saleEndsAt: number | null;
  nextSaleAt: number;
  inStock: boolean;
  stockBackAt: number | null;
  /** Simulated clock (ms) and the wall-clock time it corresponds to. */
  simNow: number;
  wallAt: number;
};

export function sandboxRetailersFor(p: SandboxProduct): (typeof SANDBOX_RETAILERS)[number][] {
  const h = hash(p.sku);
  const count = 2 + (h % 2);
  const start = h % SANDBOX_RETAILERS.length;
  return Array.from({ length: count }, (_, i) => SANDBOX_RETAILERS[(start + i) % SANDBOX_RETAILERS.length]);
}

function regularAt(p: SandboxProduct, bias: number, t: number): number {
  const ageYears = Math.max(0, (t - Date.parse(p.released_on)) / (365 * DAY));
  return charm(Math.max(p.msrp * 0.6, p.msrp * bias * (1 - p.sale.decline * ageYears)));
}

function seasonalHit(t: number): { key: string } | null {
  const d = new Date(t).toISOString().slice(0, 10);
  const y = Number(d.slice(0, 4));
  for (const ev of SEASONAL_EVENTS) {
    if (!["black-friday", "summer-prime", "october-deals", "holiday"].includes(ev.key)) continue;
    const [a, b] = ev.range(y);
    if (d >= a && d <= b) return { key: ev.key };
  }
  return null;
}

/** Per-listing mean gap: product-level sale frequency ≈ p.sale.every across its retailers. */
function listingEvery(p: SandboxProduct): number {
  return p.sale.every * sandboxRetailersFor(p).length * 1.0;
}

function drawGap(r: () => number, every: number): number {
  return Math.max(7, -Math.log(1 - r()) * every * 0.8 + every * 0.2);
}

function step(p: SandboxProduct, bias: number, s: SimState, t: number, r: () => number, dtDays = 1): SimState {
  const next = { ...s, simNow: t };
  next.regular = regularAt(p, bias, t);
  if (!next.inStock && next.stockBackAt != null && t >= next.stockBackAt) {
    next.inStock = true;
    next.stockBackAt = null;
  }
  if (next.salePrice != null && next.saleEndsAt != null && t >= next.saleEndsAt) {
    next.salePrice = null;
    next.saleEndsAt = null;
    next.nextSaleAt = t + drawGap(r, listingEvery(p)) * DAY;
  }
  const season = seasonalHit(t);
  const seasonalStart =
    next.salePrice == null && season && r() < p.sale.seasonal * (season.key === "black-friday" ? 0.9 : 0.35) * 0.25 * dtDays;
  if (next.salePrice == null && (t >= next.nextSaleAt || seasonalStart)) {
    const [d0, d1] = p.sale.depth;
    let depth = d0 + (d1 - d0) * r();
    if (season?.key === "black-friday") depth = Math.min(0.45, depth + 0.04);
    next.salePrice = charm(((next.regular + 1) / 100) * (1 - depth));
    const [l0, l1] = p.sale.dur;
    next.saleEndsAt = t + (l0 + (l1 - l0) * r()) * DAY;
  }
  // Occasional stock-outs, more common for GPUs.
  const outRate = p.category === "gpu" ? 0.012 : 0.003;
  if (next.inStock && r() < outRate * dtDays) {
    next.inStock = false;
    next.stockBackAt = t + (2 + 6 * r()) * DAY;
  }
  return next;
}

function priceOf(s: SimState): number {
  return s.salePrice ?? s.regular;
}

/** Seed sandbox retailers, catalog and synthetic history. Idempotent. */
export function seedSandbox(now = Date.now()): { products: number; listings: number; observations: number } {
  if (getMeta("sandbox_seeded_at")) return { products: 0, listings: 0, observations: 0 };
  let products = 0;
  let listings = 0;
  let observations = 0;
  runAs("system", null, () =>
    tx(() => {
      for (const r of SANDBOX_RETAILERS) ensureRetailer({ id: r.id, name: r.name, domain: r.domain, provider: "sandbox", is_sandbox: true });
      for (const p of SANDBOX_PRODUCTS) {
        if (p.launchAfterHours) continue;
        const { product } = upsertProduct(sandboxProductInput(p));
        products++;
        for (const ret of sandboxRetailersFor(p)) {
          const conditions: ("new" | "refurbished")[] = p.refurb && ret.id === "ret_fabrikam" ? ["new", "refurbished"] : ["new"];
          for (const condition of conditions) {
            const listing = upsertListing({
              product_id: product.id,
              retailer_id: ret.id,
              external_id: p.sku,
              condition,
              url: sandboxUrl(ret.domain, p.sku) + (condition === "refurbished" ? "?condition=refurbished" : ""),
              list_price_cents: charm(p.msrp),
            });
            listings++;
            const bias = ret.bias * (condition === "refurbished" ? 0.78 : 1);
            observations += generateHistory(p, bias, listing.id, now);
          }
        }
      }
      setMeta("sandbox_seeded_at", new Date(now).toISOString());
    }),
  );
  return { products, listings, observations };
}

export function sandboxProductInput(p: SandboxProduct) {
  return {
    identity_key: `sandbox:${p.sku.toLowerCase()}`,
    family_key: p.family,
    name: p.name,
    brand: p.brand,
    model: p.model,
    variant: p.variant ?? null,
    category: p.category,
    specs: p.specs,
    description: null,
    image_url: null,
    released_on: p.released_on,
    source: "sandbox",
    is_sandbox: true,
  };
}

function generateHistory(p: SandboxProduct, bias: number, listingId: string, now: number): number {
  const r = rng(hash(listingId + p.sku));
  const days = p.historyDays ?? 365;
  const released = Date.parse(p.released_on);
  const startT = Math.max(now - days * DAY, released + 3 * DAY);
  if (startT >= now) return 0;
  let s: SimState = {
    regular: regularAt(p, bias, startT),
    salePrice: null,
    saleEndsAt: null,
    nextSaleAt: startT + drawGap(r, listingEvery(p)) * DAY * r(),
    inStock: true,
    stockBackAt: null,
    simNow: startT,
    wallAt: startT,
  };
  let count = 0;
  let lastPrice: number | null = null;
  let lastStock: boolean | null = null;
  let lastRecorded = 0;
  for (let t = startT; t < now; t += DAY) {
    s = step(p, bias, s, t, r);
    const price = priceOf(s);
    if (price !== lastPrice || s.inStock !== lastStock || t - lastRecorded >= 7 * DAY) {
      const at = new Date(t + Math.floor(r() * 6 * 3600_000)).toISOString();
      run(
        "INSERT INTO price_observations (listing_id, observed_at, price_cents, in_stock, source, synthetic) VALUES (?, ?, ?, ?, 'sandbox', 1)",
        listingId,
        at,
        price,
        s.inStock ? 1 : 0,
      );
      lastPrice = price;
      lastStock = s.inStock;
      lastRecorded = t;
      count++;
    }
  }
  s = { ...step(p, bias, s, now, r, 0), wallAt: now };
  run(
    "UPDATE listings SET current_price_cents = ?, in_stock = ?, last_checked_at = ?, last_changed_at = ? WHERE id = ?",
    priceOf(s),
    s.inStock ? 1 : 0,
    new Date(now).toISOString(),
    new Date(now).toISOString(),
    listingId,
  );
  run(
    "INSERT INTO price_observations (listing_id, observed_at, price_cents, in_stock, source, synthetic) VALUES (?, ?, ?, ?, 'sandbox', 1)",
    listingId,
    new Date(now).toISOString(),
    priceOf(s),
    s.inStock ? 1 : 0,
  );
  saveState(listingId, s);
  return count + 1;
}

function saveState(listingId: string, s: SimState) {
  run(
    "INSERT INTO sim_state (listing_id, state) VALUES (?, ?) ON CONFLICT(listing_id) DO UPDATE SET state = excluded.state",
    listingId,
    JSON.stringify(s),
  );
}

function loadState(listingId: string): SimState | null {
  const r = get<{ state: string }>("SELECT state FROM sim_state WHERE listing_id = ?", listingId);
  return r ? JSON.parse(r.state) : null;
}

export function simSpeed(): number {
  const v = Number(process.env.SIM_SPEED || "1");
  return Number.isFinite(v) && v > 0 ? Math.min(v, 1440) : 1;
}

/**
 * Advance the simulation for one sandbox listing to "now" and return its current price.
 * With SIM_SPEED > 1, simulated time runs faster than wall-clock time.
 */
export function simulatedPrice(listingId: string, now = Date.now()): { price_cents: number; in_stock: boolean } | null {
  const listing = getListing(listingId);
  if (!listing) return null;
  const p = SANDBOX_PRODUCTS.find((x) => x.sku === listing.external_id);
  const ret = SANDBOX_RETAILERS.find((x) => x.id === listing.retailer_id);
  if (!p || !ret) return null;
  const bias = ret.bias * (listing.condition === "refurbished" ? 0.78 : 1);
  let s = loadState(listingId);
  if (!s) {
    s = {
      regular: regularAt(p, bias, now),
      salePrice: null,
      saleEndsAt: null,
      nextSaleAt: now + drawGap(rng(hash(listingId)), listingEvery(p)) * DAY,
      inStock: true,
      stockBackAt: null,
      simNow: now,
      wallAt: now,
    };
  }
  // Simulated time advances SIM_SPEED times faster than wall-clock time.
  const simTarget = s.simNow + Math.max(0, now - s.wallAt) * simSpeed();
  const r = rng(hash(listingId + String(now)));
  const stepMs = 6 * 3600_000;
  while (s.simNow + stepMs <= simTarget) s = step(p, bias, s, s.simNow + stepMs, r, 0.25);
  s = { ...s, wallAt: now - (simTarget - s.simNow) / simSpeed() };
  saveState(listingId, s);
  return { price_cents: priceOf(s), in_stock: s.inStock };
}

/** Sandbox products whose launch time has passed but are not in the catalog yet. */
export function launchedSandboxProducts(now = Date.now()): SandboxProduct[] {
  const seeded = getMeta("sandbox_seeded_at");
  if (!seeded) return [];
  const speed = simSpeed();
  const known = new Set(all<{ identity_key: string }>("SELECT identity_key FROM products WHERE is_sandbox = 1").map((r) => r.identity_key));
  return SANDBOX_PRODUCTS.filter(
    (p) =>
      p.launchAfterHours != null &&
      !known.has(`sandbox:${p.sku.toLowerCase()}`) &&
      now >= Date.parse(seeded) + (p.launchAfterHours * 3600_000) / speed,
  );
}


/** Remove all sandbox (development) data. Used when SANDBOX_MARKET=off. Idempotent. */
export function purgeSandbox(): number {
  const products = all<{ id: string }>("SELECT id FROM products WHERE is_sandbox = 1").map((r) => r.id);
  if (!products.length && !getMeta("sandbox_seeded_at")) return 0;
  tx(() => {
    const inProducts = "(SELECT id FROM products WHERE is_sandbox = 1)";
    const inListings = `(SELECT id FROM listings WHERE product_id IN ${inProducts})`;
    for (const sql of [
      `DELETE FROM price_observations WHERE listing_id IN ${inListings}`,
      `DELETE FROM sim_state WHERE listing_id IN ${inListings}`,
      `DELETE FROM forecasts WHERE product_id IN ${inProducts}`,
      `DELETE FROM listings WHERE product_id IN ${inProducts}`,
      `DELETE FROM watchlist_candidates WHERE product_id IN ${inProducts}`,
      `DELETE FROM watches WHERE product_id IN ${inProducts}`,
      `DELETE FROM notifications WHERE product_id IN ${inProducts}`,
      `DELETE FROM reference_prices WHERE product_id IN ${inProducts}`,
      `DELETE FROM products WHERE is_sandbox = 1`,
      `DELETE FROM retailers WHERE is_sandbox = 1`,
      `DELETE FROM meta WHERE key IN ('sandbox_seeded_at', 'discovered_at:sandbox')`,
    ])
      run(sql);
  });
  return products.length;
}
