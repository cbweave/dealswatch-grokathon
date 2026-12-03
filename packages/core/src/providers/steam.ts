/**
 * Steam store (PC games). Public storefront API:
 *   /api/appdetails?appids=<id>                       product details
 *   /api/appdetails?appids=a,b,c&filters=price_overview   batch price check
 *   /api/storesearch?term=...                         search
 */
import type { Listing } from "../types.ts";
import type { PollResult, Provider, ResolvedOffer } from "./types.ts";

const API = "https://store.steampowered.com/api";
const RETAILER = { id: "ret_steam", name: "Steam", domain: "store.steampowered.com" };

/** Well-known games imported when the catalog is first built. */
const STARTER_APPS = [1245620, 2622380, 1091500, 1086940, 1174180, 2358720, 553850, 1145350, 413150, 367520, 2246340, 1030300];

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Steam responded ${res.status}`);
  return (await res.json()) as T;
}

function offerFrom(appid: number, d: any): ResolvedOffer | null {
  const po = d.price_overview;
  if (!po && !d.is_free) return null; // not purchasable (unreleased or delisted)
  if (po && po.currency !== "USD") return null;
  return {
    product: {
      identity_key: `steam:${appid}`,
      name: d.name,
      brand: d.publishers?.[0] ?? d.developers?.[0] ?? null,
      model: d.name,
      variant: "PC (Steam)",
      category: "video-game",
      specs: { platform: "PC", genre: (d.genres ?? []).map((g: any) => String(g.description).toLowerCase()) },
      description: d.short_description ?? null,
      image_url: d.header_image ?? null,
      released_on: d.release_date?.date ? new Date(`${d.release_date.date} UTC`).toISOString().slice(0, 10) || null : null,
      source: "steam",
    },
    retailer: RETAILER,
    listing: {
      external_id: String(appid),
      condition: "new",
      url: `https://store.steampowered.com/app/${appid}/`,
      list_price_cents: po && po.initial > po.final ? po.initial : null,
    },
    price_cents: po ? po.final : 0,
    in_stock: true,
  };
}

async function details(appid: number): Promise<ResolvedOffer | null> {
  const r = await getJson<any>(`${API}/appdetails?appids=${appid}&cc=us&l=en`);
  const d = r[appid];
  return d?.success ? offerFrom(appid, d.data) : null;
}

export const steamProvider: Provider = {
  key: "steam",
  label: "Steam store",
  enabled: () => process.env.STEAM !== "off",
  pollEveryMinutes: 60,
  discoverEveryMinutes: 24 * 60,
  handlesUrl: (url) => url.hostname === "store.steampowered.com" && /\/app\/\d+/.test(url.pathname),
  async resolveUrl(url) {
    const offer = await details(Number(url.pathname.match(/\/app\/(\d+)/)![1]));
    return offer ? [offer] : [];
  },
  async search(query, { limit = 5 }) {
    const r = await getJson<any>(`${API}/storesearch/?term=${encodeURIComponent(query)}&cc=us&l=en`);
    const out: ResolvedOffer[] = [];
    for (const item of (r.items ?? []).filter((i: any) => i.type === "app").slice(0, limit)) {
      const offer = await details(item.id);
      if (offer) out.push(offer);
    }
    return out;
  },
  async poll(listing) {
    return (await this.pollMany!([listing])).get(listing.id) ?? null;
  },
  /** Steam prices many apps in one request. */
  async pollMany(listings: Listing[]) {
    const out = new Map<string, PollResult>();
    for (let i = 0; i < listings.length; i += 50) {
      const batch = listings.slice(i, i + 50);
      const r = await getJson<any>(`${API}/appdetails?appids=${batch.map((l) => l.external_id).join(",")}&cc=us&filters=price_overview`);
      for (const l of batch) {
        const d = r[l.external_id];
        if (!d?.success) continue;
        const po = d.data?.price_overview; // absent for free games (data is [])
        out.set(l.id, { price_cents: po ? po.final : 0, in_stock: true });
      }
    }
    return out;
  },
  async discover() {
    const out: ResolvedOffer[] = [];
    for (const appid of STARTER_APPS) {
      const offer = await details(appid).catch(() => null);
      if (offer) out.push(offer);
    }
    return out;
  },
};
