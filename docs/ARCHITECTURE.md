# DealWatch architecture

> Traditional deal trackers watch products. DealWatch watches intentions.

## Shape

```
customer-web (Vite/React :5173) ──/api──▶ customer-api (Hono :4001) ─┐
                                                                       │ signed webhook
                                   monitor (in ops) ──────────────────┤ request.submitted, price.changed, ...
                                                                       ▼
employee-web (Vite/React :5174) ──/api──▶ employee-api / ops (Hono :4002)
                                           /hooks/events  ingress → events (outbox)
                                           dispatcher ──Bearer──▶ Grok Bot routine webhook
                                           /mcp, /ops/tools ◀──── Grok Bot tool calls
                                                     │
                                          packages/core (domain, tools, forecasting)
                                                     │
                                            SQLite (node:sqlite, WAL)
```

- **TypeScript monorepo** (npm workspaces). `packages/core` holds the domain logic. The two APIs
  are thin Hono servers, and the two frontends are Vite + React.
- **SQLite via built-in `node:sqlite`.** Nothing native to compile, and one file. Both APIs open
  it in WAL mode. The schema is SQL-portable if Postgres is needed later.
- **No ORM.** Small hand-written queries in `repo.ts` and `tools.ts`.

## Grok Bot as the employees

Grok Bot does the work that needs judgment. Deterministic software provides the facts and the
guardrails.

| Role | Grok Bot (judgment) | Deterministic capability |
|---|---|---|
| Customer onboarding | Picks which search result the customer means; writes the answer | `resolve_product_url`, `search_catalog`, `record_request_result` |
| Personal shopper | Interprets intent into must / prefer / budget / stretch; accepts or rejects candidates with rationale | `save_watchlist_spec` (schema-validated), `evaluate_candidates`, `update_watchlist_candidates` (refuses matches that fail hard requirements) |
| Catalog manager | Normalizes specs from raw retailer data | `update_product_specs` (attribute keys validated) |
| Pricing analyst | Explains and acts on forecasts | `run_forecast` (statistical model; no LLM numbers) |
| Market monitor / notifications | Decides who to notify and words the message | `find_affected`, `send_notification` (preferences, daily cap, de-duplication enforced) |
| Operations | Completes or fails the workflow | `get_event` (context + playbook), `complete_event`, `fail_event` |

Every call goes through `invokeTool`, which runs it as an actor and records an `operations` row.
The employee app is built entirely from those rows, so it shows what actually happened.

Playbooks (`packages/core/src/playbooks.ts`) are returned by `get_event`, so the procedures are
versioned with the code. The Grok Bot routine instructions stay short.

## Events and webhooks

| Event | Producer | Workflow |
|---|---|---|
| `request.submitted` | customer-api (link / search / intent) | 1 Onboarding & discovery |
| `watchlist.requirements_changed` | customer-api (edited prompt or spec) | 1 |
| `price.changed` | monitor (drop ≥ 3%, or a watch target crossed) | 2 Market monitoring |
| `stock.changed` | monitor (back in stock) | 2 |
| `product.discovered` | monitor (provider discovery) | 2 |

- Producers send events to `/hooks/events` with `X-DealWatch-Signature: t=<unix>,v1=<hmac-sha256(secret, "t.body")>`.
  Timestamps more than 5 minutes off are rejected. The ingress is idempotent on event `id` and
  `dedupe_key`.
- Provider failures are tracked in the `integrations` table and shown in the employee app; they don't start Grok Bot runs.
- The outbox in the `events` table moves through `pending → dispatched → running → completed | failed`.
  Retries use backoff, stalled runs are re-dispatched, and dispatch is rate-limited per routine
  to stay inside Grok Bot's limits.
- The monitor only emits events that could matter to a customer: the product has a watch, is a
  live watchlist candidate, or could newly fit an active watchlist. Price increases never start a
  run; the monitor just keeps candidates' budget status factual. This keeps Grok Bot runs for real
  business work.

## Data model (key tables)

- `products`: one row per **variant**, unique by `identity_key`. The key comes from a GTIN/UPC,
  then brand + model + variant, then retailer SKU. `family_key` groups variants for display only.
- `listings`: one offer per retailer, external ID and **condition**. New and refurbished are
  never mixed.
- `price_observations`: **append-only**. Every row has a `source` and a `synthetic` flag.
  Unchanged prices are re-recorded at most once a day as proof of the check.
- `forecasts`: every forecast, with its full payload, actor and triggering event. Forecasts are
  scored after 30 days (`evaluation`, Brier score).
- `watches` and `watchlists` / `watchlist_candidates`: specific-product tracking and dynamic
  watchlists. Each candidate has a status, fit score, the checks it passed, the rationale, and
  who added it.
- `requests`, `events`, `operations`, `notifications` (unique `dedupe_key`), `integrations`.

## Forecasting (`packages/core/src/forecast.ts`, model `sale-renewal-1`)

1. Build a daily series of the cheapest in-stock new-condition offer, forward-filled from observations.
2. Take a rolling reference price (80th percentile of the trailing 60 days). A sale day is ≥ 5% below it.
3. Extract sale episodes (start, length, depth). Estimate the frequency, the gaps between sales,
   the time since the last sale, and the long-run trend.
4. P(sale starts in each week) blends an empirical renewal estimate, conditioned on time since the
   last sale, with a smoothed Poisson rate. It is then lifted for seasonal events (Black Friday,
   holiday, mid-July, October, back to school, Presidents' Day, Memorial Day) by the lift measured
   in this product's own history, or a mild prior when the history doesn't cover the event.
5. Expected sale prices come from the empirical depth quantiles applied to the projected
   reference price. P(target) = P(sale) × P(depth ≥ the depth needed).
6. Buy/wait compares the current price with the historical low, the typical sale price and the
   expected saving from waiting. Each forecast carries its evidence, limitations and confidence.
7. With fewer than 21 days of history or fewer than 3 observations, the status is
   `insufficient_data` and no predictions are made.

Quality is measured, not assumed. `backtest()` replays the model at past dates using only the
data available then. The employee app shows the Brier score, skill versus the base rate, and a
calibration chart. On the sandbox market its skill over always predicting the base rate is
modest and varies with the simulated seeds (roughly −5% to +10%); the console shows the current
figure.

## Data providers (`packages/core/src/providers`)

| Provider | What it gives | Credentials |
|---|---|---|
| Shopify storefronts (`SHOPIFY_STORES`; default Keychron, Lamzu, Glorious, Epomaker, ATK, Endgame Gear, Pwnage, HyperX, Soundcore, Audeze) | Real catalogs, prices, stock, compare-at prices and images from each store's public storefront JSON. The catalog is imported on first start and re-scanned every 6 h; products added later become `product.discovered` events. One catalog request prices a whole store, so hourly polling is cheap. Each Shopify variant is its own product. | none |
| Steam store | Real PC game prices, discounts and images. A starter set is imported; customers or Grok Bot add more by link or search. Prices are batch-checked hourly. | none |
| CheapShark API | The same games' prices at other PC stores (GOG, Fanatical, GreenManGaming, Epic, ...) and each game's all-time low, stored in `reference_prices` and used as forecast evidence. Terms: free, descriptive User-Agent, deal links go through CheapShark redirects, no bulk catalog building (DealWatch only looks up games already in its catalog, 25 per request, every 6 h). | none |
| Sandbox market | Simulated retailers, synthetic year of history, live simulation, a product launch for discovery. **Labeled as development data everywhere.** | none |
| Best Buy Products API | Real current price, availability, specs (raw), UPC. No history. DealWatch builds history from its own observations going forward. | `BESTBUY_API_KEY` (free at developer.bestbuy.com) |
| Retailer page reader | schema.org `Product`/`Offer` JSON-LD from customer-submitted links. SSRF-guarded, polled ≤ every 6 h. Many large retailers block automated requests; failures are reported. | none |

Sources checked and not used: Amazon, Walmart, Newegg and B&H block automated reading; Keepa and
similar price-history APIs are paid; IsThereAnyDeal (game price history) and eBay need a free
developer key and could be added later. Shopify stores are only read through their public
storefront JSON, which their robots.txt allows; DealWatch never calls `/search` (some stores
disallow it), and stores whose currency isn't USD are skipped.

Catalog rules applied on import (and to existing products at ops API start, `tidyCatalog`):
accessories and merchandise (keycaps, cases, keychains, replacement parts, gift cards, ...) are
categorized `other`, which keeps them out of browsing and deals but still reachable by link or
search; store taglines are dropped from names ("Liberty 4 | True Wireless Earbuds" → "Liberty 4");
refurbished and renewed items get the `refurbished` condition.

New providers implement the `Provider` interface (`resolveUrl`, `search`, `poll`, `discover`).
Historical price APIs (for example Keepa for Amazon) are paid and were deliberately left out of the
initial build; they would plug in the same way and backfill `price_observations` with their own `source`.

## Security notes

- Agents: customers' agents use personal keys (hashed, revocable, read or read-and-act) on the
  customer API's `/mcp`, limited to their own account and rate-limited; staff agents get named
  `OPS_AGENT_KEYS` (optionally read-only) on the ops API and are recorded as `agent:<name>`.
  See `docs/AGENT_ACCESS.md`.
- Customer and supervisor sessions are random tokens. Only their SHA-256 hashes are stored, in
  httpOnly SameSite=Lax cookies. Passwords are hashed with scrypt.
- Ops tools need the Bearer `OPS_TOKEN` (constant-time compare). Internal webhooks need an HMAC
  signature with a timestamp.
- Customer-submitted URLs are fetched only after resolving and blocking private, loopback and
  link-local addresses, with the check repeated on every redirect.
- Tools enforce ownership and invariants. For example, a notification can't target another
  customer's watchlist, and a candidate can't be a match if it fails a hard requirement.
