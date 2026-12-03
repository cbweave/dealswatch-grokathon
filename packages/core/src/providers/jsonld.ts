/**
 * Generic retailer page reader: schema.org Product/Offer JSON-LD embedded in product pages.
 * Used only for URLs a customer submits. Polled at most every 6 hours per listing. Many large
 * retailers block automated requests; failures are reported, never papered over.
 */
import type { Provider, ResolvedOffer } from "./types.ts";
import { normalizeKey } from "../repo.ts";
import { safeFetch } from "../net.ts";

const UA = "DealWatchBot/0.1 (price tracking for submitted product links)";

type Json = Record<string, unknown>;

function flatten(node: unknown, out: Json[] = []): Json[] {
  if (Array.isArray(node)) node.forEach((n) => flatten(n, out));
  else if (node && typeof node === "object") {
    const o = node as Json;
    out.push(o);
    if (o["@graph"]) flatten(o["@graph"], out);
  }
  return out;
}

function isType(o: Json, t: string): boolean {
  const ty = o["@type"];
  return ty === t || (Array.isArray(ty) && ty.includes(t));
}

async function fetchProductJson(url: URL): Promise<Json | null> {
  const res = await safeFetch(url, {
    headers: { "user-agent": UA, accept: "text/html" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${url.hostname} responded ${res.status}`);
  const html = (await res.text()).slice(0, 3_000_000);
  const blocks = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) {
    try {
      const product = flatten(JSON.parse(b[1].trim())).find((o) => isType(o, "Product"));
      if (product) return product;
    } catch {
      // ignore malformed block
    }
  }
  return null;
}

function offerOf(p: Json): { price: number | null; inStock: boolean | null; currency: string | null } {
  const offers = flatten(p.offers).filter((o) => isType(o, "Offer") || isType(o, "AggregateOffer"));
  const o = offers[0];
  if (!o) return { price: null, inStock: null, currency: null };
  const raw = o.price ?? o.lowPrice;
  const price = raw == null ? null : Math.round(Number(String(raw).replace(/[^0-9.]/g, "")) * 100);
  const avail = String(o.availability ?? "");
  return {
    price: price && Number.isFinite(price) ? price : null,
    inStock: avail ? /InStock|LimitedAvailability|OnlineOnly/i.test(avail) : null,
    currency: (o.priceCurrency as string) ?? null,
  };
}

function text(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "object" && "name" in (v as Json)) return String((v as Json).name);
  return String(v);
}

export const jsonLdProvider: Provider = {
  key: "jsonld",
  label: "Retailer product pages (schema.org)",
  enabled: () => process.env.JSONLD_FETCH !== "off",
  pollEveryMinutes: 360,
  handlesUrl: () => true,
  async resolveUrl(url) {
    const p = await fetchProductJson(url);
    if (!p) return [];
    const { price, inStock, currency } = offerOf(p);
    if (currency && currency !== "USD") throw new Error(`Only USD prices are supported (page uses ${currency}).`);
    const gtin = text(p.gtin13 ?? p.gtin12 ?? p.gtin14 ?? p.gtin);
    const brand = text(p.brand);
    const model = text(p.mpn ?? p.model);
    const sku = text(p.sku) ?? url.pathname;
    const host = url.hostname.replace(/^www\./, "");
    const image = Array.isArray(p.image) ? text(p.image[0]) : text(p.image);
    const offer: ResolvedOffer = {
      product: {
        identity_key:
          gtin && /^\d{8,14}$/.test(gtin)
            ? `gtin:${gtin.padStart(14, "0")}`
            : brand && model
              ? `model:${normalizeKey(brand, model)}`
              : `retailer:${normalizeKey(host, sku)}`,
        name: text(p.name) ?? url.toString(),
        brand,
        model,
        category: "other",
        description: text(p.description)?.slice(0, 2000) ?? null,
        image_url: image,
        source: "jsonld",
      },
      retailer: { id: `ret_${normalizeKey(host)}`, name: host, domain: url.hostname },
      listing: { external_id: sku, condition: "new", url: url.toString().split("#")[0], list_price_cents: null },
      price_cents: price,
      in_stock: inStock,
    };
    return [offer];
  },
  async poll(listing) {
    if (!listing.url) return null;
    const p = await fetchProductJson(new URL(listing.url));
    if (!p) return null;
    const { price, inStock } = offerOf(p);
    return price == null ? null : { price_cents: price, in_stock: inStock };
  },
};
