# DealWatch: notes for AI coding agents

Read `README.md` (quick start) and `docs/ARCHITECTURE.md` (design) first. This file is the short
version of how to work in the repo.

## Setup and commands

```bash
npm install
cp .env.example .env      # defaults work locally; no keys needed
npm run dev               # customer-api :4001, employee-api :4002, customer-web :5173, employee-web :5174
npm test                  # node:test suites in packages/core/test
npm run typecheck         # tsc for every workspace
```

- Node 24+ (uses built-in `node:sqlite`). TypeScript runs directly via `tsx`; there is no build step for the APIs.
- The database is `data/dealwatch.sqlite` (git-ignored). Delete it for a clean slate. If you change
  the schema in `packages/core/src/db.ts` in a way old databases can't handle, bump `SCHEMA_VERSION`.
- Before running `npm run dev`, check whether ports 4001/4002/5173/5174 are already in use: the
  user may have their own copy running. Don't kill processes you didn't start.

## Layout

| Path | What |
|---|---|
| `packages/core/src` | All domain logic: `db.ts` (schema), `repo.ts`, `forecast.ts`, `matching.ts`, `tools.ts` (business capabilities), `playbooks.ts`, `events.ts`, `ops.ts` (dispatcher + market monitor), `standin.ts`, `providers/` (data sources), `sandbox/` |
| `apps/customer-api`, `apps/employee-api` | Thin Hono servers over core |
| `apps/customer-web`, `apps/employee-web` | Vite + React; `/api` is proxied to the matching API |
| `packages/ui/base.css` | Design tokens and base components for the ops console (`apps/employee-web/src/styles.css` imports it). The customer site has its own tokens in `apps/customer-web/src/styles.css` |
| `docs/` | Architecture and Grok Bot setup |

## Rules of the codebase

- **Grok Bot operates the business.** Business actions are tools in `packages/core/src/tools.ts`,
  called by Grok Bot (MCP `/mcp`, REST `/ops/tools`) or the in-process stand-in. New business
  behavior means a new or changed tool plus a playbook update in `playbooks.ts`, not logic hidden
  in an API route. Every tool call is logged to `operations`.
- **Never invent data.** No made-up prices, specs, history or forecasts. Forecast numbers come from
  `forecast.ts` (deterministic statistics). Sandbox data must stay flagged (`is_sandbox`,
  `synthetic`) and labeled in the UI.
- **Price observations are append-only.** Never update or delete rows in `price_observations`.
- **Product identity:** each variant/configuration and each condition is separate (`identity_key`,
  listing `condition`). Don't merge them.
- **Data sources:** only free sources we're permitted to use. Respect robots.txt and API terms
  (see `docs/ARCHITECTURE.md`, "Data providers"); never scrape sites that block automated access.
  New sources implement the `Provider` interface in `providers/types.ts` and are registered in
  `providers/index.ts`. Tests must not hit the network (they set `SHOPIFY/STEAM/CHEAPSHARK/JSONLD_FETCH=off`).
- **Events:** producers send signed webhooks to `/hooks/events`; the outbox in `events` is
  dispatched to Grok Bot routines. Keep workflows completable end to end by Grok Bot.
- **Agent access:** customers' agents use `apps/customer-api/src/agent.ts` (tools call the customer
  routes in-process, identity comes from the key); staff agents use the ops tools with their own
  key (`OPS_AGENT_KEYS`, actor `agent:<name>`). New ops tools that change nothing should set
  `readOnly` so read-only keys can use them. See `docs/AGENT_ACCESS.md`.
- Keep it simple: plain SQL, no ORM, no new dependencies without a clear need.

## UI conventions

- Use each app's tokens (customer site: `:root` in `apps/customer-web/src/styles.css`; console:
  `packages/ui/base.css`); don't hard-code colors. Every color has a dark-mode value.
- Customer site: blue (`--brand`) is the primary action and links; cards (`.card`), pills for
  status. Console: ink (`.btn.primary`) for the main action, blue for links and data.
- Green, amber and red only carry meaning (savings or good, caution, problems) in both apps.

## Before you finish

Run `npm run typecheck` and `npm test`. For UI changes, check the page at desktop and phone width.
Don't commit `.env` or anything in `data/`.
