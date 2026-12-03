/**
 * CheapShark (https://apidocs.cheapshark.com): free public API for PC game prices across stores
 * (GOG, Fanatical, GreenManGaming, Humble, Epic, ...) plus each game's all-time lowest price.
 *
 * Terms we follow: no key needed; send a descriptive User-Agent; customers are sent to deals through
 * CheapShark redirect links; no bulk catalog building. DealWatch only looks up games already in its
 * catalog (from Steam), batched 25 per request, every few hours.
 */
import type { Listing } from "../types.ts";
import type { PollResult, Provider, ResolvedOffer } from "./types.ts";
import { all, get } from "../db.ts";
import { setReferencePrice } from "../repo.ts";

const API = "https://www.cheapshark.com/api/1.0";
const UA = "DealWatch/0.1 (price comparison app; uses the CheapShark API)";

type Deal = { storeID: string; dealID: string; price: string; retailPrice: string };
type Game = { info: { title: string; steamAppID: string | null }; cheapestPriceEver: { price: string; date: number }; deals: Deal[] };

let lastCall = 0;
async function getJson<T>(path: string): Promise<T> {
  // Stay gentle: at most ~2 requests per second.
  const wait = lastCall + 500 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  const res = await fetch(`${API}${path}`, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 429) throw new Error(`CheapShark rate limit (retry after ${res.headers.get("retry-after") ?? "?"}s)`);
  if (!res.ok) throw new Error(`CheapShark responded ${res.status}`);
  return (await res.json()) as T;
}

let storeNames: Map<string, string> | null = null;
async function stores(): Promise<Map<string, string>> {
  if (!storeNames) {
    const list = await getJson<{ storeID: string; storeName: string; isActive: number }[]>("/stores");
    storeNames = new Map(list.filter((s) => s.isActive === 1).map((s) => [s.storeID, s.storeName]));
  }
  return storeNames;
}

const cents = (v: string) => Math.round(Number(v) * 100);

/** Steam is tracked directly; CheapShark adds the other stores. */
function skipStore(storeID: string): boolean {
  return storeID === "1" && process.env.STEAM !== "off";
}

function recordLow(productId: string, g: Game) {
  if (!g.cheapestPriceEver?.price) return;
  setReferencePrice(productId, "cheapshark", "all_time_low", cents(g.cheapestPriceEver.price), new Date(g.cheapestPriceEver.date * 1000).toISOString().slice(0, 10));
}

async function gamesById(ids: string[]): Promise<Record<string, Game>> {
  const out: Record<string, Game> = {};
  for (let i = 0; i < ids.length; i += 25) Object.assign(out, await getJson<Record<string, Game>>(`/games?ids=${ids.slice(i, i + 25).join(",")}`));
  return out;
}

export const cheapSharkProvider: Provider = {
  key: "cheapshark",
  label: "CheapShark (PC game stores)",
  enabled: () => process.env.CHEAPSHARK !== "off",
  pollEveryMinutes: 360,
  discoverEveryMinutes: 360,
  handlesUrl: () => false,
  async poll(listing) {
    return (await this.pollMany!([listing])).get(listing.id) ?? null;
  },
  async pollMany(listings: Listing[]) {
    const out = new Map<string, PollResult>();
    const games = await gamesById([...new Set(listings.map((l) => l.external_id.split(":")[0]))]);
    for (const l of listings) {
      const [gameID, storeID] = l.external_id.split(":");
      const g = games[gameID];
      if (!g) continue;
      recordLow(l.product_id, g);
      const d = g.deals.find((x) => x.storeID === storeID);
      // A store that no longer lists the game has stopped selling it.
      out.set(l.id, d ? { price_cents: cents(d.price), in_stock: true } : { price_cents: l.current_price_cents ?? 0, in_stock: false });
    }
    return out;
  },
  /** Add other stores' offers for Steam games already in the catalog. */
  async discover() {
    const names = await stores();
    const steamGames = all<{ id: string; identity_key: string }>("SELECT id, identity_key FROM products WHERE identity_key LIKE 'steam:%'");
    const ids: { productId: string; appid: string; gameID: string }[] = [];
    for (const p of steamGames) {
      const appid = p.identity_key.slice("steam:".length);
      const known = get<{ external_id: string }>(
        "SELECT l.external_id FROM listings l JOIN retailers r ON r.id = l.retailer_id WHERE l.product_id = ? AND r.provider = 'cheapshark' LIMIT 1",
        p.id,
      );
      if (known) ids.push({ productId: p.id, appid, gameID: known.external_id.split(":")[0] });
      else {
        const [hit] = await getJson<{ gameID: string }[]>(`/games?steamAppID=${appid}`);
        if (hit) ids.push({ productId: p.id, appid, gameID: hit.gameID });
      }
    }
    const games = await gamesById(ids.map((x) => x.gameID));
    const offers: ResolvedOffer[] = [];
    for (const { productId, appid, gameID } of ids) {
      const g = games[gameID];
      if (!g) continue;
      recordLow(productId, g);
      for (const d of g.deals) {
        const name = names.get(d.storeID);
        if (!name || skipStore(d.storeID)) continue;
        offers.push({
          // Same identity as the Steam product, so offers attach to it.
          product: { identity_key: `steam:${appid}`, name: g.info.title, category: "video-game", source: "steam" },
          retailer: { id: `ret_cs_${d.storeID}`, name, domain: null },
          listing: {
            external_id: `${gameID}:${d.storeID}`,
            condition: "new",
            url: `https://www.cheapshark.com/redirect?dealID=${d.dealID}`,
            list_price_cents: cents(d.retailPrice) > cents(d.price) ? cents(d.retailPrice) : null,
          },
          price_cents: cents(d.price),
          in_stock: true,
        });
      }
    }
    return offers;
  },
};
