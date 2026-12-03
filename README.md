# DealWatch

Grokathon submission snapshot.

**Traditional deal trackers watch products. DealWatch watches intentions.**

DealWatch is a predictive shopping platform. Customers paste a product link, search, or describe
what they want ("a wireless gaming mouse under 60 g for less than $80"). DealWatch then finds
matching products, forecasts their prices, and tells the customer when buying makes sense.

The business is operated by **Grok Bot**. Business events reach it as webhooks, and it
completes each workflow with DealWatch's tools. The customer and employee apps show the results.

## What's here

| Path | What |
|---|---|
| `apps/customer-web` | Customer site: search / paste / describe, product pages with price history, forecast and buy-or-wait advice, tracking, dynamic watchlists, alerts, account |
| `apps/customer-api` | Customer backend; hands work to operations as signed `request.submitted` webhooks |
| `apps/employee-web` | Supervisor console: what Grok Bot is doing (live activity), workflows with step timelines, requests, catalog, watchlists, forecast accuracy, notifications, integrations, setup |
| `apps/employee-api` | Ops backend: webhook ingress, outbox dispatcher to Grok Bot routines, MCP server for Grok Bot (`/mcp`), market monitor, supervisor API |
| `packages/core` | Domain: schema, providers, forecasting, matching, tools, playbooks, events, stand-in |
| `packages/ui` | Design tokens and base styles for the ops console (the customer site has its own stylesheet) |
| `docs/ARCHITECTURE.md` | Design and decisions |
| `docs/GROK_BOT_SETUP.md` | Connecting Grok Bot (connector + two routines) |
| `docs/AGENT_ACCESS.md` | Using DealWatch from AI agents: customer MCP (personal keys) and staff MCP |
| `docs/SUBMISSION.md` | Grokathon writeup: the two workflows, bot templates, architecture |
| `docs/DEMO.md` | Demo setup and a 5-minute script |
| `demo/` | Recorder for the demo video (`npm run demo:video`) |

## Quick start

You need **Node.js 24 or newer** (`node -v`). Nothing else: the database is a local SQLite file and
all data sources are free with no keys.

```bash
git clone https://github.com/cbweave/dealswatch-grokathon.git
cd dealswatch-grokathon
npm install
cp .env.example .env
npm run dev
```

`npm run dev` starts four processes. When the log shows `DealWatch ops API on http://127.0.0.1:4002`,
give it about 20 seconds to import the real product catalog, then open:

| App | URL | Login |
|---|---|---|
| Customer site | http://localhost:5173 | Create an account on the site |
| Employee console | http://localhost:5174 | `supervisor@dealwatch.local` / `supervisor-local-only` (set in `.env`) |

Things to try: click a category, open a product, paste a Steam or Shopify product link, or type
"Hall effect keyboard under $100" and click **Create watchlist**. No account is needed to start:
guests create one inline and the watchlist starts as soon as they're in. To use DealWatch from
an AI agent (MCP), create a key under **Account → AI agents**; see `docs/AGENT_ACCESS.md`. Watch it happen in the
employee console under **Live activity** and **Workflows**. To connect Grok Bot, follow the
checklist in the console under **Grok Bot → Connection & playbooks**. Giving a demo? See
`docs/DEMO.md`; to record a demo video, see `demo/README.md`.

Stop everything with Ctrl+C.

### What it runs on

- **Real retailers, free and keyless:** ten brand stores (Keychron, Lamzu, Glorious, Epomaker, ATK,
  Endgame Gear, Pwnage, HyperX incl. HP monitors and laptops, Soundcore, Audeze), Steam, and the
  same games at other PC stores via the CheapShark API. Prices are re-checked hourly and DealWatch
  keeps its own price history from then on. Forecasts for a product start once it has 3 weeks of
  history (games get advice right away from CheapShark's all-time low).
- **Pasted links:** Steam, any Shopify store, and shops that publish schema.org product data are
  read directly. For stores that block automated reading (Amazon, Walmart, Newegg) DealWatch looks
  for the same product at a store it can track. Best Buy works with a free `BESTBUY_API_KEY`.
- **Grok Bot:** until routines are configured, `GROK_BOT_MODE=inprocess` runs a labeled stand-in
  that follows the same playbooks with the same tools. See `docs/GROK_BOT_SETUP.md` to connect it.
- **Sandbox market (optional, off by default):** `SANDBOX_MARKET=on` adds fictional retailers with
  a year of synthetic history so forecasts and price-drop alerts can be tried immediately. It's
  labeled as development data everywhere; switching it off removes it on the next start. With it
  on, `SIM_SPEED=1440` makes simulated prices move a day per minute.

### Tests

```bash
npm test          # forecasting, matching, providers, and both workflows end to end
npm run typecheck
```

### Troubleshooting

- **`EADDRINUSE` / port already in use:** another copy is running. Stop it, or free ports
  4001, 4002, 5173 and 5174.
- **"Database … uses schema N, this build needs M":** the schema changed after a pull. Delete the
  local database and restart: `rm data/dealwatch.sqlite*` (you'll re-create your account).
- **Empty catalog:** the first import needs internet access and takes ~20 seconds; check the ops
  API log lines for `shopify`, `steam` or `cheapshark` errors. The employee console's Overview
  shows each integration's status.
- **Want a clean slate:** stop the app and `rm data/dealwatch.sqlite*`.

For AI coding assistants working in this repo, see `AGENTS.md`.

## The two Grok Bot workflows

1. **Customer onboarding & product discovery** (`request.submitted`, `watchlist.requirements_changed`).
   The customer submits a link, search or intention. Grok Bot identifies the product, or interprets
   the intention into a structured spec. It then discovers and evaluates candidates, runs forecasts,
   builds the watch or dynamic watchlist, and publishes the answer.
2. **Market monitoring & opportunity detection** (`price.changed`, `stock.changed`, `product.discovered`).
   The monitor stores observations and emits significant changes. Grok Bot refreshes the forecast,
   finds affected watches and watchlists, updates candidates, decides who to notify, and notifies them.

## Credentials

| What | Needed for | Where |
|---|---|---|
| Grok Bot routine webhook URLs + keys (×2) | Real Grok Bot operation | Grok Bot desktop → routine → Webhook |
| A public URL for the ops API (tunnel or deploy) | Grok Bot reaching `/mcp` | e.g. `cloudflared tunnel --url http://localhost:4002` |
| `BESTBUY_API_KEY` (optional) | Real current prices for Best Buy products | developer.bestbuy.com |
