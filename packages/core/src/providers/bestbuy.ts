/**
 * Best Buy Products API (https://developer.bestbuy.com). Current prices and availability only;
 * the API has no price history, so DealWatch builds history from its own observations.
 */
import type { Provider, ResolvedOffer } from "./types.ts";
import { normalizeKey } from "../repo.ts";

const BASE = "https://api.bestbuy.com/v1/products";
const FIELDS =
  "sku,name,salePrice,regularPrice,onlineAvailability,url,image,manufacturer,modelNumber,upc,color,categoryPath.name,shortDescription,details.name,details.value";

type BBProduct = {
  sku: number;
  name: string;
  salePrice: number;
  regularPrice: number;
  onlineAvailability: boolean;
  url: string;
  image?: string;
  manufacturer?: string;
  modelNumber?: string;
  upc?: string;
  color?: string;
  shortDescription?: string;
  categoryPath?: { name: string }[];
  details?: { name: string; value: string }[];
};

let lastCall = 0;
async function call(query: string, params: Record<string, string> = {}): Promise<BBProduct[]> {
  const key = process.env.BESTBUY_API_KEY;
  if (!key) throw new Error("BESTBUY_API_KEY not set");
  // Best Buy allows 5 requests/second per key; stay well under it.
  const wait = lastCall + 250 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  const qs = new URLSearchParams({ apiKey: key, format: "json", show: FIELDS, pageSize: "10", ...params });
  const res = await fetch(`${BASE}(${query})?${qs}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Best Buy API ${res.status}`);
  const body = (await res.json()) as { products: BBProduct[] };
  return body.products ?? [];
}

function categoryOf(p: BBProduct): string {
  const path = (p.categoryPath ?? []).map((c) => c.name.toLowerCase()).join(" / ");
  const name = p.name.toLowerCase();
  if (/mice|mouse/.test(path)) return "mouse";
  if (/monitor/.test(path)) return "monitor";
  if (/laptop/.test(path)) return "laptop";
  if (/graphics cards|gpu/.test(path)) return "gpu";
  if (/keyboard/.test(path)) return "keyboard";
  if (/headphone|earbud/.test(path)) return "headphones";
  if (/video games/.test(path) && !/console/.test(name)) return "video-game";
  return "other";
}

function toOffer(p: BBProduct): ResolvedOffer {
  const details: Record<string, string> = {};
  for (const d of p.details ?? []) details[d.name] = d.value;
  return {
    product: {
      identity_key: p.upc ? `gtin:${p.upc.padStart(14, "0")}` : `retailer:${normalizeKey("bestbuy", String(p.sku))}`,
      name: p.name,
      brand: p.manufacturer ?? null,
      model: p.modelNumber ?? null,
      variant: p.color ?? null,
      category: categoryOf(p),
      // Raw retailer attributes are kept under "raw:" keys; normalized specs are set by Grok Bot
      // (update_product_specs) after reading them.
      specs: Object.fromEntries(Object.entries(details).slice(0, 40).map(([k, v]) => [`raw:${k}`, v])),
      description: p.shortDescription ?? null,
      image_url: p.image ?? null,
      source: "bestbuy",
    },
    retailer: { id: "ret_bestbuy", name: "Best Buy", domain: "www.bestbuy.com" },
    listing: { external_id: String(p.sku), condition: /open-box|refurbished/i.test(p.name) ? "refurbished" : "new", url: p.url, list_price_cents: Math.round(p.regularPrice * 100) },
    price_cents: Math.round(p.salePrice * 100),
    in_stock: p.onlineAvailability,
  };
}

export const bestBuyProvider: Provider = {
  key: "bestbuy",
  label: "Best Buy Products API",
  enabled: () => Boolean(process.env.BESTBUY_API_KEY),
  pollEveryMinutes: 60,
  handlesUrl: (url) => /(^|\.)bestbuy\.com$/.test(url.hostname),
  async resolveUrl(url) {
    const sku = url.searchParams.get("skuId") ?? url.pathname.match(/\/(\d{6,8})\.p/)?.[1] ?? url.pathname.match(/\/sku\/(\d+)/)?.[1];
    if (!sku) return [];
    return (await call(`sku=${sku}`)).map(toOffer);
  },
  async search(query, { limit = 8 }) {
    const words = query
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1)
      .slice(0, 6);
    if (!words.length) return [];
    const q = words.map((w) => `search=${encodeURIComponent(w)}`).join("&");
    return (await call(q, { pageSize: String(limit) })).map(toOffer);
  },
  async poll(listing) {
    const [p] = await call(`sku=${listing.external_id}`);
    return p ? { price_cents: Math.round(p.salePrice * 100), in_stock: p.onlineAvailability } : null;
  },
};
