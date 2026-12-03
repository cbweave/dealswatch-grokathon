import { run, all } from "../db.ts";
import { ensureRetailer, findListingByUrl, getProduct, getProductByIdentity, recordObservation, upsertListing, upsertProduct } from "../repo.ts";
import type { Listing, Product } from "../types.ts";
import { nowIso } from "../util.ts";
import { SANDBOX_PRODUCTS, SANDBOX_RETAILERS, sandboxUrl } from "../sandbox/catalog.ts";
import { launchedSandboxProducts, sandboxProductInput, sandboxRetailersFor, simulatedPrice } from "../sandbox/sim.ts";
import type { Provider, ResolvedOffer } from "./types.ts";
import { bestBuyProvider } from "./bestbuy.ts";
import { jsonLdProvider } from "./jsonld.ts";
import { shopifyProvider } from "./shopify.ts";
import { steamProvider } from "./steam.ts";
import { cheapSharkProvider } from "./cheapshark.ts";

export type { Provider, ResolvedOffer } from "./types.ts";

export const sandboxProvider: Provider = {
  key: "sandbox",
  label: "Sandbox market (development data)",
  enabled: () => process.env.SANDBOX_MARKET !== "off",
  pollEveryMinutes: 0,
  handlesUrl: (url) => SANDBOX_RETAILERS.some((r) => r.domain === url.hostname),
  async resolveUrl(url) {
    const sku = url.pathname.split("/").filter(Boolean).pop()?.toUpperCase();
    const p = SANDBOX_PRODUCTS.find((x) => x.sku === sku);
    const ret = SANDBOX_RETAILERS.find((r) => r.domain === url.hostname);
    if (!p || !ret) return [];
    // Unreleased sandbox products can't be looked up before they launch.
    if (p.launchAfterHours != null && !launchedSandboxProducts().includes(p) && !getProductByIdentity(`sandbox:${p.sku.toLowerCase()}`)) return [];
    return [sandboxOffer(p, ret)];
  },
  async poll(listing) {
    return simulatedPrice(listing.id);
  },
  async discover() {
    return launchedSandboxProducts().flatMap((p) => sandboxRetailersFor(p).map((ret) => sandboxOffer(p, ret)));
  },
};

function sandboxOffer(p: (typeof SANDBOX_PRODUCTS)[number], ret: (typeof SANDBOX_RETAILERS)[number]): ResolvedOffer {
  return {
    product: sandboxProductInput(p),
    retailer: { id: ret.id, name: ret.name, domain: ret.domain, is_sandbox: true },
    listing: { external_id: p.sku, condition: "new", url: sandboxUrl(ret.domain, p.sku), list_price_cents: p.msrp * 100 - 1 },
    price_cents: null,
    in_stock: null,
  };
}

/** Order matters for URLs: the first provider that can read a URL wins; the page reader is last. */
export const PROVIDERS: Provider[] = [sandboxProvider, steamProvider, cheapSharkProvider, bestBuyProvider, shopifyProvider, jsonLdProvider];

export function providerFor(listing: Listing | { retailer_id: string }): Provider | null {
  const r = all<{ provider: string }>("SELECT provider FROM retailers WHERE id = ?", listing.retailer_id)[0];
  return PROVIDERS.find((p) => p.key === r?.provider) ?? null;
}

export function providerStatus(): { key: string; label: string; enabled: boolean }[] {
  return PROVIDERS.map((p) => ({ key: p.key, label: p.label, enabled: p.enabled() }));
}

export function setIntegrationStatus(name: string, ok: boolean, detail: string): void {
  const now = nowIso();
  run(
    `INSERT INTO integrations (name, ok, detail, last_ok_at, last_error_at, last_error, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET ok = excluded.ok, detail = excluded.detail, checked_at = excluded.checked_at,
       last_ok_at = COALESCE(excluded.last_ok_at, integrations.last_ok_at),
       last_error_at = COALESCE(excluded.last_error_at, integrations.last_error_at),
       last_error = COALESCE(excluded.last_error, integrations.last_error)`,
    name,
    ok ? 1 : 0,
    detail,
    ok ? now : null,
    ok ? null : now,
    ok ? null : detail,
    now,
  );
}

/** Store a resolved offer: product (by identity), retailer, listing, and a first observation. */
export async function ingestOffer(
  offer: ResolvedOffer,
  provider: Provider,
): Promise<{ product: Product; listing: Listing; createdProduct: boolean }> {
  ensureRetailer({ ...offer.retailer, provider: provider.key });
  const { product, created } = upsertProduct(offer.product);
  const listing = upsertListing({ product_id: product.id, retailer_id: offer.retailer.id, ...offer.listing });
  let price = offer.price_cents;
  let inStock = offer.in_stock;
  if (price == null) {
    const polled = await provider.poll(listing);
    if (polled) {
      price = polled.price_cents;
      inStock = polled.in_stock;
    }
  }
  const current = price != null ? recordObservation(listing.id, price, inStock, provider.key, { synthetic: provider.key === "sandbox" }).listing : listing;
  return { product: getProduct(product.id)!, listing: current, createdProduct: created };
}

export class UnsupportedUrlError extends Error {}

/** Identify a product from a retailer URL. Known URLs resolve from the catalog without a fetch. */
export async function resolveUrl(raw: string): Promise<{ product: Product; listings: Listing[]; createdProduct: boolean; provider: string }> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UnsupportedUrlError("That doesn't look like a valid URL.");
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new UnsupportedUrlError("Only http(s) URLs are supported.");
  const known = findListingByUrl(url.toString());
  if (known) return { product: getProduct(known.product_id)!, listings: [known], createdProduct: false, provider: "catalog" };
  const candidates = PROVIDERS.filter((p) => p.enabled() && p.handlesUrl(url) && p.resolveUrl);
  if (!candidates.length) throw new UnsupportedUrlError(`No enabled data provider can read ${url.hostname}.`);
  let offers: ResolvedOffer[] = [];
  let provider: Provider = candidates[0];
  let lastError = "";
  for (const p of candidates) {
    try {
      offers = await p.resolveUrl!(url);
      provider = p;
      if (offers.length) break;
    } catch (err) {
      lastError = (err as Error).message;
    }
  }
  if (!offers.length && lastError) {
    // Big stores answer automated requests with 403/404/429/503 or drop them; to a customer these all mean "unreadable".
    const blocked = /fetch failed|responded \d{3}|timeout|aborted/i.test(lastError);
    throw new UnsupportedUrlError(
      blocked
        ? `DealWatch can't read ${url.hostname.replace(/^www\./, "")} pages directly (the store blocks automated price checks, or the link is wrong).` +
            (url.hostname.endsWith("bestbuy.com") && !bestBuyProvider.enabled() ? " Best Buy support needs a BESTBUY_API_KEY." : "")
        : lastError,
    );
  }
  if (!offers.length) throw new UnsupportedUrlError(`Couldn't identify a product at that ${url.hostname} page.`);
  let createdProduct = false;
  let product: Product | null = null;
  const listings: Listing[] = [];
  for (const offer of offers) {
    const r = await ingestOffer(offer, provider);
    createdProduct ||= r.createdProduct;
    product = r.product;
    listings.push(r.listing);
  }
  return { product: product!, listings, createdProduct, provider: provider.key };
}

/** Search external providers that support search and import results into the catalog. */
export async function searchProviders(query: string, opts: { category?: string; limit?: number } = {}): Promise<Product[]> {
  const out: Product[] = [];
  for (const provider of PROVIDERS) {
    if (!provider.enabled() || !provider.search) continue;
    try {
      const offers = await provider.search(query, opts);
      for (const offer of offers) out.push((await ingestOffer(offer, provider)).product);
      setIntegrationStatus(provider.key, true, `search ok (${offers.length} results)`);
    } catch (err) {
      setIntegrationStatus(provider.key, false, `search failed: ${(err as Error).message}`);
    }
  }
  return out;
}

