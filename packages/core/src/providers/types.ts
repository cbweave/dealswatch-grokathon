import type { Listing } from "../types.ts";
import type { ProductInput } from "../repo.ts";

export type ResolvedOffer = {
  product: ProductInput;
  retailer: { id: string; name: string; domain: string | null; is_sandbox?: boolean };
  listing: { external_id: string; condition: Listing["condition"]; url: string | null; list_price_cents: number | null };
  price_cents: number | null;
  in_stock: boolean | null;
};

export type PollResult = { price_cents: number; in_stock: boolean | null } | null;

export interface Provider {
  key: string;
  label: string;
  /** Provider is configured and usable. */
  enabled(): boolean;
  /** Minimum minutes between polls of one listing (respect rate limits and terms). */
  pollEveryMinutes: number;
  handlesUrl(url: URL): boolean;
  resolveUrl?(url: URL): Promise<ResolvedOffer[]>;
  search?(query: string, opts: { category?: string; limit?: number }): Promise<ResolvedOffer[]>;
  poll(listing: Listing): Promise<PollResult>;
  /** Price many listings in few requests (keyed by listing id). */
  pollMany?(listings: Listing[]): Promise<Map<string, PollResult>>;
  /** Everything this provider currently offers, for market discovery. New products become events. */
  discover?(): Promise<ResolvedOffer[]>;
  /** Minimum minutes between discovery scans (default: every sweep). */
  discoverEveryMinutes?: number;
}
