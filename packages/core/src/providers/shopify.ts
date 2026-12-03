/**
 * Shopify storefronts (many direct-to-consumer brands: Keychron, Lamzu, Glorious, ...).
 * Uses each store's public storefront JSON:
 *   /products/<handle>.js     one product with variants (prices in cents, availability, images)
 *   /products.json?page=N     the store catalog (one request returns up to 250 products' prices)
 * Both are allowed by these stores' robots.txt. Whole catalogs are imported, so search runs on the
 * local catalog (some stores disallow /search). Each Shopify variant is its own product.
 * Stores whose currency isn't USD are skipped.
 */
import type { Listing } from "../types.ts";
import type { PollResult, Provider, ResolvedOffer } from "./types.ts";
import { categorize, extractSpecs, stripHtml } from "./specs.ts";
import { normalizeKey } from "../repo.ts";
import { safeFetch } from "../net.ts";

const UA = "DealWatchBot/0.1 (price tracking)";

const STORE_NAMES: Record<string, string> = {
  "keychron.com": "Keychron",
  "lamzu.com": "Lamzu",
  "gloriousgaming.com": "Glorious",
  "epomaker.com": "Epomaker",
  "atk.store": "ATK",
  "endgamegear.com": "Endgame Gear",
  "pwnage.com": "Pwnage",
  "hyperx.com": "HyperX",
  "us.soundcore.com": "Soundcore",
  "audeze.com": "Audeze",
};

export const DEFAULT_SHOPIFY_STORES = Object.keys(STORE_NAMES).join(",");

export function shopifyStores(): string[] {
  return (process.env.SHOPIFY_STORES || DEFAULT_SHOPIFY_STORES)
    .split(",")
    .map((s) => s.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, ""))
    .filter(Boolean);
}

const bareHost = (host: string) => host.replace(/^www\./, "");

function retailerFor(host: string) {
  const h = bareHost(host);
  return { id: `ret_shop_${normalizeKey(h)}`, name: STORE_NAMES[h] ?? h, domain: h };
}

async function getJson<T>(url: string): Promise<T> {
  const res = await safeFetch(new URL(url), { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} responded ${res.status}`);
  return (await res.json()) as T;
}

// The two storefront JSON shapes, normalized.
type Variant = { id: number; title: string; price: number; compareAt: number | null; available: boolean; image: string | null };
type ShopProduct = { id: number; handle: string; title: string; vendor: string; type: string; tags: string[]; description: string; image: string | null; variants: Variant[] };

const img = (src: string | null | undefined) => (src ? (src.startsWith("//") ? `https:${src}` : src) : null);
const dollarsToCents = (v: string | number | null | undefined) => (v == null || v === "" ? null : Math.round(Number(v) * 100));

/** /products/<handle>.js (prices in cents). */
function fromJs(p: any): ShopProduct {
  return {
    id: p.id,
    handle: p.handle,
    title: p.title,
    vendor: p.vendor,
    type: p.type ?? "",
    tags: p.tags ?? [],
    description: p.description ?? "",
    image: img(p.featured_image),
    variants: p.variants.map((v: any) => ({
      id: v.id,
      title: v.title,
      price: v.price,
      compareAt: v.compare_at_price || null,
      available: Boolean(v.available),
      image: img(v.featured_image?.src),
    })),
  };
}

/** /products.json (prices as dollar strings). */
function fromCatalog(p: any): ShopProduct {
  const images: Record<number, string> = {};
  for (const i of p.images ?? []) for (const vid of i.variant_ids ?? []) images[vid] = i.src;
  return {
    id: p.id,
    handle: p.handle,
    title: p.title,
    vendor: p.vendor,
    type: p.product_type ?? "",
    tags: p.tags ?? [],
    description: p.body_html ?? "",
    image: img(p.images?.[0]?.src),
    variants: p.variants.map((v: any) => ({
      id: v.id,
      title: v.title,
      price: dollarsToCents(v.price)!,
      compareAt: dollarsToCents(v.compare_at_price),
      available: Boolean(v.available),
      image: img(images[v.id]),
    })),
  };
}

/** The variant tracked when a URL names none: first available, else first. */
function pickVariant(p: ShopProduct, variantId?: string | null): Variant | undefined {
  if (variantId) return p.variants.find((v) => String(v.id) === variantId);
  return p.variants.find((v) => v.available) ?? p.variants[0];
}

/** Some stores append a tagline: "Liberty 4 | High-Quality Sound True Wireless Earbuds" -> "Liberty 4". */
export function cleanTitle(title: string): string {
  return title.split(" | ")[0].trim() || title;
}

/** Refurbished and renewed items are separate products from new ones. */
export function conditionOf(title: string): "new" | "refurbished" {
  return /\b(refurbished|renewed|certified pre-owned)\b/i.test(title) ? "refurbished" : "new";
}

function toOffer(host: string, p: ShopProduct, v: Variant): ResolvedOffer {
  const h = bareHost(host);
  const variantLabel = v.title && v.title !== "Default Title" ? v.title : null;
  const description = stripHtml(p.description).slice(0, 2000);
  const category = categorize(p.title, p.type, p.tags.join(" "));
  return {
    product: {
      identity_key: `shopify:${h}:${v.id}`,
      family_key: `shopify:${h}:${p.id}`,
      name: cleanTitle(p.title),
      brand: STORE_NAMES[h] ?? p.vendor ?? null,
      model: p.title,
      variant: variantLabel,
      category,
      specs: extractSpecs(category, `${p.title} ${variantLabel ?? ""}`, description),
      description: description || null,
      image_url: v.image ?? p.image,
      source: "shopify",
    },
    retailer: retailerFor(h),
    listing: {
      external_id: String(v.id),
      condition: conditionOf(p.title),
      url: `https://${h}/products/${p.handle}?variant=${v.id}`,
      list_price_cents: v.compareAt && v.compareAt > v.price ? v.compareAt : null,
    },
    price_cents: v.price,
    in_stock: v.available,
  };
}

async function fetchProduct(host: string, handle: string): Promise<ShopProduct> {
  return fromJs(await getJson<any>(`https://${host}/products/${encodeURIComponent(handle)}.js`));
}

/** Whole catalog, paginated. */
async function fetchCatalog(host: string, maxPages = 4): Promise<ShopProduct[]> {
  const out: ShopProduct[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const body = await getJson<{ products: any[] }>(`https://${host}/products.json?limit=250&page=${page}`);
    out.push(...body.products.map(fromCatalog));
    if (body.products.length < 250) break;
  }
  return out;
}

const currencyChecked = new Map<string, string | null>();

/** The store's base currency from its storefront page (Shopify.currency), cached per process. */
async function storeCurrency(host: string): Promise<string | null> {
  if (currencyChecked.has(host)) return currencyChecked.get(host)!;
  const res = await safeFetch(new URL(`https://${host}/`), { headers: { "user-agent": UA }, signal: AbortSignal.timeout(15_000) });
  const html = (await res.text()).slice(0, 500_000);
  const cur = html.match(/Shopify\.currency\s*=\s*\{"active":"([A-Z]{3})"/)?.[1] ?? html.match(/"currency":"([A-Z]{3})"/)?.[1] ?? null;
  currencyChecked.set(host, cur);
  return cur;
}

async function assertUsd(host: string): Promise<void> {
  const cur = await storeCurrency(host);
  if (cur !== "USD") throw new Error(`${host} prices are in ${cur ?? "an unknown currency"}; only USD stores are supported.`);
}

function handleOf(url: URL): string | null {
  return url.pathname.match(/\/products\/([^/?#]+)/)?.[1] ?? null;
}

export const shopifyProvider: Provider = {
  key: "shopify",
  label: "Shopify storefronts",
  enabled: () => process.env.SHOPIFY !== "off",
  pollEveryMinutes: 60,
  discoverEveryMinutes: 360,
  // Any /products/<handle> URL might be a Shopify store; non-Shopify sites fall through to the page reader.
  handlesUrl: (url) => Boolean(handleOf(url)),
  async resolveUrl(url) {
    const handle = handleOf(url)!;
    const p = await fetchProduct(url.hostname, handle);
    await assertUsd(url.hostname);
    const v = pickVariant(p, url.searchParams.get("variant"));
    return v ? [toOffer(url.hostname, p, v)] : [];
  },
  async poll(listing) {
    const url = new URL(listing.url!);
    const p = await fetchProduct(url.hostname, handleOf(url)!);
    const v = p.variants.find((x) => String(x.id) === listing.external_id);
    return v ? { price_cents: v.price, in_stock: v.available } : null;
  },
  /** One catalog request per store prices every tracked variant in it. */
  async pollMany(listings: Listing[]) {
    const out = new Map<string, PollResult>();
    const byHost = new Map<string, Listing[]>();
    for (const l of listings) {
      const host = bareHost(new URL(l.url!).hostname);
      byHost.set(host, [...(byHost.get(host) ?? []), l]);
    }
    for (const [host, ls] of byHost) {
      const variants = new Map<string, Variant>();
      for (const p of await fetchCatalog(host)) for (const v of p.variants) variants.set(String(v.id), v);
      for (const l of ls) {
        const v = variants.get(l.external_id);
        // Not in the catalog listing (unlisted product): fall back to the product endpoint.
        out.set(l.id, v ? { price_cents: v.price, in_stock: v.available } : await this.poll(l).catch(() => null));
      }
    }
    return out;
  },
  async discover() {
    const offers: ResolvedOffer[] = [];
    for (const host of shopifyStores()) {
      try {
        await assertUsd(host);
        for (const p of await fetchCatalog(host)) {
          if (categorize(p.title, p.type, p.tags.join(" ")) === "other") continue;
          const v = pickVariant(p);
          if (v && v.price > 0) offers.push(toOffer(host, p, v)); // $0 = free downloads, not products
        }
      } catch (err) {
        console.warn(`shopify discovery skipped ${host}: ${(err as Error).message}`);
      }
    }
    return offers;
  },
};
