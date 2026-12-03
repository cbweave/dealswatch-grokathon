import { all, get, run } from "./db.ts";
import { DEFAULT_PREFS, type Listing, type Product, type SpecValue, type UserPrefs } from "./types.ts";
import { asBool, id, nowIso } from "./util.ts";
import { currentActor } from "./actor.ts";

type ProductRow = Omit<Product, "specs" | "is_sandbox"> & { specs: string; is_sandbox: number };

export function mapProduct(r: ProductRow): Product {
  return { ...r, specs: JSON.parse(r.specs), is_sandbox: asBool(r.is_sandbox) };
}

export function getProduct(productId: string): Product | null {
  const r = get<ProductRow>("SELECT * FROM products WHERE id = ?", productId);
  return r ? mapProduct(r) : null;
}

export function getProductByIdentity(identityKey: string): Product | null {
  const r = get<ProductRow>("SELECT * FROM products WHERE identity_key = ?", identityKey);
  return r ? mapProduct(r) : null;
}

export function normalizeKey(...parts: (string | null | undefined)[]): string {
  return parts
    .filter((p): p is string => Boolean(p && p.trim()))
    .map((p) =>
      p
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, ""),
    )
    .join(":");
}

export type ProductInput = {
  identity_key: string;
  family_key?: string | null;
  name: string;
  brand?: string | null;
  model?: string | null;
  variant?: string | null;
  category: string;
  specs?: Record<string, SpecValue>;
  description?: string | null;
  image_url?: string | null;
  released_on?: string | null;
  source: string;
  is_sandbox?: boolean;
};

/** Insert or update a product by identity key. Returns the product and whether it was new. */
export function upsertProduct(input: ProductInput): { product: Product; created: boolean } {
  const existing = getProductByIdentity(input.identity_key);
  const now = nowIso();
  if (existing) {
    const specs = { ...existing.specs, ...(input.specs ?? {}) };
    run(
      `UPDATE products SET name = ?, brand = COALESCE(?, brand), model = COALESCE(?, model), variant = COALESCE(?, variant),
         category = ?, specs = ?, description = COALESCE(?, description), image_url = COALESCE(?, image_url),
         released_on = COALESCE(?, released_on), updated_at = ? WHERE id = ?`,
      input.name,
      input.brand ?? null,
      input.model ?? null,
      input.variant ?? null,
      input.category,
      JSON.stringify(specs),
      input.description ?? null,
      input.image_url ?? null,
      input.released_on ?? null,
      now,
      existing.id,
    );
    return { product: getProduct(existing.id)!, created: false };
  }
  const pid = id("prd");
  run(
    `INSERT INTO products (id, identity_key, family_key, name, brand, model, variant, category, specs, description, image_url,
       released_on, source, is_sandbox, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    pid,
    input.identity_key,
    input.family_key ?? null,
    input.name,
    input.brand ?? null,
    input.model ?? null,
    input.variant ?? null,
    input.category,
    JSON.stringify(input.specs ?? {}),
    input.description ?? null,
    input.image_url ?? null,
    input.released_on ?? null,
    input.source,
    input.is_sandbox ? 1 : 0,
    currentActor(),
    now,
    now,
  );
  return { product: getProduct(pid)!, created: true };
}

type ListingRow = Omit<Listing, "in_stock" | "active" | "retailer_sandbox"> & {
  in_stock: number | null;
  active: number;
  retailer_sandbox: number;
};

function mapListing(r: ListingRow): Listing {
  return {
    ...r,
    in_stock: r.in_stock == null ? null : asBool(r.in_stock),
    active: asBool(r.active),
    retailer_sandbox: asBool(r.retailer_sandbox),
  };
}

const LISTING_SELECT = `SELECT l.*, r.name AS retailer_name, r.is_sandbox AS retailer_sandbox
  FROM listings l JOIN retailers r ON r.id = l.retailer_id`;

export function listingsForProduct(productId: string): Listing[] {
  return all<ListingRow>(`${LISTING_SELECT} WHERE l.product_id = ? AND l.active = 1 ORDER BY l.current_price_cents`, productId).map(
    mapListing,
  );
}

export function getListing(listingId: string): Listing | null {
  const r = get<ListingRow>(`${LISTING_SELECT} WHERE l.id = ?`, listingId);
  return r ? mapListing(r) : null;
}

export function findListing(retailerId: string, externalId: string, condition: string): Listing | null {
  const r = get<ListingRow>(
    `${LISTING_SELECT} WHERE l.retailer_id = ? AND l.external_id = ? AND l.condition = ?`,
    retailerId,
    externalId,
    condition,
  );
  return r ? mapListing(r) : null;
}

export function findListingByUrl(url: string): Listing | null {
  const clean = url.split(/[?#]/)[0].replace(/\/$/, "").toLowerCase();
  const r = get<ListingRow>(`${LISTING_SELECT} WHERE lower(rtrim(l.url, '/')) = ?`, clean);
  return r ? mapListing(r) : null;
}

export function ensureRetailer(r: { id: string; name: string; domain?: string | null; provider: string; is_sandbox?: boolean }): void {
  run(
    `INSERT INTO retailers (id, name, domain, provider, is_sandbox) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, domain = excluded.domain`,
    r.id,
    r.name,
    r.domain ?? null,
    r.provider,
    r.is_sandbox ? 1 : 0,
  );
}

export function upsertListing(input: {
  product_id: string;
  retailer_id: string;
  external_id: string;
  condition?: Listing["condition"];
  url?: string | null;
  list_price_cents?: number | null;
}): Listing {
  const condition = input.condition ?? "new";
  const existing = findListing(input.retailer_id, input.external_id, condition);
  if (existing) {
    if (existing.product_id !== input.product_id) {
      throw new Error(
        `Listing ${input.retailer_id}/${input.external_id}/${condition} already belongs to product ${existing.product_id}`,
      );
    }
    run(
      "UPDATE listings SET url = COALESCE(?, url), list_price_cents = COALESCE(?, list_price_cents), active = 1 WHERE id = ?",
      input.url ?? null,
      input.list_price_cents ?? null,
      existing.id,
    );
    return getListing(existing.id)!;
  }
  const lid = id("lst");
  run(
    `INSERT INTO listings (id, product_id, retailer_id, external_id, condition, url, list_price_cents, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    lid,
    input.product_id,
    input.retailer_id,
    input.external_id,
    condition,
    input.url ?? null,
    input.list_price_cents ?? null,
    nowIso(),
  );
  return getListing(lid)!;
}

export type ObservationChange = {
  listing: Listing;
  previous_price_cents: number | null;
  price_cents: number;
  previous_in_stock: boolean | null;
  in_stock: boolean | null;
  price_changed: boolean;
  stock_changed: boolean;
  first: boolean;
};

/**
 * Append a price observation and update the listing's current state.
 * Observations are append-only; an unchanged price still advances last_checked_at, and is
 * stored at most once per day so the history shows that the price was verified.
 */
export function recordObservation(
  listingId: string,
  priceCents: number,
  inStock: boolean | null,
  source: string,
  opts: { synthetic?: boolean; at?: string } = {},
): ObservationChange {
  const listing = getListing(listingId);
  if (!listing) throw new Error(`Unknown listing ${listingId}`);
  const at = opts.at ?? nowIso();
  const first = listing.current_price_cents == null;
  const priceChanged = !first && listing.current_price_cents !== priceCents;
  const stockChanged = !first && inStock != null && listing.in_stock != null && listing.in_stock !== inStock;
  const last = get<{ observed_at: string }>(
    "SELECT observed_at FROM price_observations WHERE listing_id = ? ORDER BY observed_at DESC LIMIT 1",
    listingId,
  );
  const sameDay = last && last.observed_at.slice(0, 10) === at.slice(0, 10);
  if (first || priceChanged || stockChanged || !sameDay) {
    run(
      "INSERT INTO price_observations (listing_id, observed_at, price_cents, in_stock, source, synthetic) VALUES (?, ?, ?, ?, ?, ?)",
      listingId,
      at,
      priceCents,
      inStock == null ? null : inStock ? 1 : 0,
      source,
      opts.synthetic ? 1 : 0,
    );
  }
  run(
    `UPDATE listings SET current_price_cents = ?, in_stock = ?, last_checked_at = ?,
       last_changed_at = CASE WHEN ? THEN ? ELSE last_changed_at END WHERE id = ?`,
    priceCents,
    inStock == null ? null : inStock ? 1 : 0,
    at,
    first || priceChanged || stockChanged ? 1 : 0,
    at,
    listingId,
  );
  return {
    listing: getListing(listingId)!,
    previous_price_cents: listing.current_price_cents,
    price_cents: priceCents,
    previous_in_stock: listing.in_stock,
    in_stock: inStock,
    price_changed: priceChanged,
    stock_changed: stockChanged,
    first,
  };
}

export type Observation = { observed_at: string; price_cents: number; in_stock: number | null; synthetic: number; source: string };

export function observations(listingId: string, sinceIso?: string): Observation[] {
  return all<Observation>(
    `SELECT observed_at, price_cents, in_stock, synthetic, source FROM price_observations
     WHERE listing_id = ? AND observed_at >= ? ORDER BY observed_at`,
    listingId,
    sinceIso ?? "0000",
  );
}

/** Best current new-condition, in-stock offer for a product (falls back to any offer). */
export function bestOffer(productId: string): Listing | null {
  const ls = listingsForProduct(productId).filter((l) => l.current_price_cents != null);
  const pool = ls.filter((l) => l.condition === "new" && l.in_stock !== false);
  const pick = (pool.length ? pool : ls).sort((a, b) => a.current_price_cents! - b.current_price_cents!)[0];
  return pick ?? null;
}

// Users and sessions

export type User = { id: string; email: string; name: string; prefs: UserPrefs; created_at: string };

export function getUser(userId: string): User | null {
  const r = get<{ id: string; email: string; name: string; prefs: string; created_at: string }>(
    "SELECT id, email, name, prefs, created_at FROM users WHERE id = ?",
    userId,
  );
  return r ? { ...r, prefs: { ...DEFAULT_PREFS, ...JSON.parse(r.prefs) } } : null;
}

// Reference prices from outside sources

export type ReferencePrice = { source: string; kind: string; price_cents: number; observed_on: string | null };

export function setReferencePrice(productId: string, source: string, kind: string, priceCents: number, observedOn: string | null): void {
  run(
    `INSERT INTO reference_prices (product_id, source, kind, price_cents, observed_on, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(product_id, source, kind) DO UPDATE SET price_cents = excluded.price_cents, observed_on = excluded.observed_on, updated_at = excluded.updated_at`,
    productId,
    source,
    kind,
    priceCents,
    observedOn,
    nowIso(),
  );
}

export function referencePrices(productId: string): ReferencePrice[] {
  return all<ReferencePrice>("SELECT source, kind, price_cents, observed_on FROM reference_prices WHERE product_id = ?", productId);
}
