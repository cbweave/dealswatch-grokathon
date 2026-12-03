# DealWatch: bot templates and architecture

**Theme: automate a business.** DealWatch is a personal-shopping service run by Grok Bot.
Customers tell it what they want ("a wireless gaming mouse under 60 g for less than $80"), and
DealWatch's operations staff, Grok Bot, turns that into a watchlist, watches real store prices,
predicts sales, and tells each customer when something is worth buying. People supervise from an
ops console; Grok Bot does the day-to-day work.

| Requirement | DealWatch |
|---|---|
| Customer-facing app (front end + back end) | `apps/customer-web` (React) + `apps/customer-api` (Hono): search, paste a link, or describe a need; watchlists, tracking, alerts |
| Employee-facing app (front end + back end) | `apps/employee-web` (React) + `apps/employee-api` (Hono): live activity, workflows with step timelines, requests, catalog, forecasts, Grok Bot connection |
| Two full workflows run by Grok Bot | 1. Customer onboarding & discovery. 2. Market monitoring & opportunities |
| Triggered by webhooks from the apps | Each business event is a signed webhook to the ops API, which POSTs it to the matching Grok Bot routine's webhook |

## The two workflows

The shape is the same as the Maize Air example: an app fires a webhook, Grok Bot does the work
with the business's own tools, and both apps update.

### Workflow 1: customer onboarding & discovery

1. **Trigger.** A customer submits a request on the customer site: a product link, a search, or
   a plain-language description. Visitors don't need an account to start: clicking
   **Create watchlist** opens an inline sign-up, and the request is submitted the moment the
   account exists (same for tracking a product with a target price). The customer API records it
   and sends a signed `request.submitted` webhook.
2. **Dispatch.** The ops API queues the event and POSTs `{event_id}` to the Grok Bot routine
   *DealWatch: customer onboarding & discovery*.
3. **Grok Bot works it** through DealWatch's MCP tools, following the playbook that
   `get_event` returns. For a description, that means: read the attribute vocabulary
   (`list_categories`), interpret the request into hard requirements, preferences and a budget
   (`save_watchlist_spec`), check the whole catalog against it (`evaluate_candidates`), choose
   the best fits plus a few just over budget with a reason for each
   (`update_watchlist_candidates`), forecast their prices (`run_forecast`), and publish the
   answer to the customer (`record_request_result`), then `complete_event`.
4. **Result.** The customer sees progress, then a watchlist: how the request was understood,
   what fits and why, and what is being watched in case it goes on sale. The console shows the
   workflow with every tool call.

Editing a watchlist's requirements sends `watchlist.requirements_changed`, and Grok Bot
re-checks the watchlist the same way.

### Workflow 2: market monitoring & opportunities

1. **Trigger.** The market monitor checks every store on a schedule (or when a supervisor clicks
   **Check prices now**). Changes that matter to a customer become signed webhooks:
   `price.changed`, `stock.changed`, `product.discovered`.
2. **Dispatch.** The ops API POSTs `{event_id}` to the routine
   *DealWatch: market monitoring & opportunities*.
3. **Grok Bot works it.** It refreshes the forecast (`run_forecast`), finds the customers and
   watchlists the change matters to (`find_affected`), updates watchlists
   (`update_watchlist_candidates`), and decides who to alert and how to word it
   (`send_notification`), then `complete_event` with a summary.
4. **Result.** The customer gets an alert ("New for your mouse watchlist: Featherlite 2 …",
   "Sony WH-1000XM5 hit your target"). The console shows the workflow, who was notified, and why.

## Bot templates

Grok Bot needs one connector and two routines. Routine instructions stay short; the detailed
procedure for each event type (the playbook) comes back from `get_event`, so it is versioned with
the code (`packages/core/src/playbooks.ts`). The console shows all of this, with copy buttons,
under **Grok Bot → Connection & playbooks**. Full setup: `docs/GROK_BOT_SETUP.md`.

### Connector

| Field | Value |
|---|---|
| Type | Custom connector (Remote HTTPS, MCP) |
| Server URL | `https://<public ops host>/mcp` |
| Header | `Authorization: Bearer <OPS_TOKEN>` |
| Tool permissions | Allow automatically (routine runs are unattended) |

### Routine 1: DealWatch: customer onboarding & discovery

Trigger: **Webhook**. Its URL and key go in `GROK_BOT_ONBOARDING_WEBHOOK_URL` / `_KEY`.

```text
You are DealWatch's operations employee. This routine runs when DealWatch receives a customer
request (a pasted product link, a product search, or a description of what they want to buy).

The webhook body contains event_id. Using the DealWatch connector:
1. Call get_event with that event_id.
2. Follow the playbook it returns, start to finish, using only DealWatch tools for data.
   Pass event_id on every tool call.
3. End with complete_event (or fail_event if the work truly can't be done).

This work is pre-approved; don't ask for confirmation. Don't invent prices, specs or forecasts.
```

### Routine 2: DealWatch: market monitoring & opportunities

Trigger: **Webhook**. Its URL and key go in `GROK_BOT_MARKET_WEBHOOK_URL` / `_KEY`.

```text
You are DealWatch's operations employee. This routine runs when DealWatch's market monitor
detects a price drop, a restock, or a newly released product.

The webhook body contains event_id. Using the DealWatch connector:
1. Call get_event with that event_id.
2. Follow the playbook it returns: refresh the forecast, find affected customers and watchlists,
   update watchlist candidates, and decide who should be notified and why.
   Pass event_id on every tool call.
3. End with complete_event (or fail_event).

This work is pre-approved; don't ask for confirmation. Only notify customers when it's genuinely
worth their attention.
```

### Playbooks (returned by `get_event`)

Every playbook starts with the same rules: run the workflow end to end; pass `event_id` on every
call; numbers come only from tools; use judgment where tools can't (interpreting intent, choosing
candidates, wording alerts); retry once on transient failures, otherwise `fail_event`; finish
with `complete_event` and a summary.

| Event | Workflow | Procedure |
|---|---|---|
| `request.submitted` (link) | 1 | Identify the product (`resolve_product_url`; if the store blocks reading, find the same product somewhere DealWatch can track), refresh prices, forecast, optionally start tracking, answer "should I buy this now?" |
| `request.submitted` (search) | 1 | Search the catalog and connected stores, pick the products the customer means, forecast the best 1–3, report honestly if nothing matched |
| `request.submitted` (description) | 1 | Interpret into a spec, evaluate the catalog, fill missing specs only from what retailers state, keep the best ~8 in budget plus up to 4 just over, one variant per product family, forecast them, publish the result |
| `watchlist.requirements_changed` | 1 | Re-interpret if the wording changed, re-evaluate, add new fits and reject ones that no longer fit, forecast, report |
| `price.changed` | 2 | Refresh the forecast, find who it matters to, update watchlists, notify on target reached, now-in-budget, new historical low, or a drop above the customer's minimum |
| `stock.changed` | 2 | On restock, alert watchers who would still want it at the current price |
| `product.discovered` | 2 | Normalize specs from what is stated, forecast, add to watchlists it truly fits, alert (`new_match` or `better_alternative`) |

### Tools (17, over MCP)

| Group | Tools |
|---|---|
| Workflow | `get_event` (context + playbook), `complete_event`, `fail_event` |
| Catalog | `list_categories`, `search_catalog`, `resolve_product_url`, `get_product`, `update_product_specs`, `refresh_prices` |
| Prediction | `run_forecast` |
| Customers | `record_request_result`, `create_watch`, `save_watchlist_spec`, `evaluate_candidates`, `update_watchlist_candidates`, `find_affected`, `send_notification` |

Tools hold the business rules, so Grok Bot's judgment can't break them: a spec must use real
attribute keys, a product that fails a hard requirement can't be marked a match, and
`send_notification` enforces each customer's preferences, a daily cap and de-duplication.

## Agents as customers and staff

DealWatch is usable by other AI agents, not only by people (`docs/AGENT_ACCESS.md`):

- **Customers' agents.** A customer creates a personal key under **Account → AI agents** and
  connects their own Grok Bot (or any MCP client) to the customer API's `/mcp`. It can search,
  read forecasts, track products, and create watchlists, which start Workflow 1 like a request
  from the website. Keys are hashed, revocable, read-only or read-and-act, limited to that
  customer's account, and rate-limited.
- **Other staff agents.** Besides Grok Bot, the business can give other agents named keys
  (`OPS_AGENT_KEYS`), optionally read-only. Their calls are recorded under their own name, so the
  audit trail shows exactly which agent did what.

## Architecture

```
customer-web ──▶ customer-api ──┐ signed webhook (request.submitted, watchlist.requirements_changed)
                                ▼
                     ops API /hooks/events ──▶ events outbox ──▶ dispatcher ──POST {event_id}──▶ Grok Bot routine
                                ▲                                                                      │
market monitor ─────────────────┘ signed webhook (price.changed, stock.changed, product.discovered)    │
                                                                                                        ▼
employee-web ──▶ employee-api ◀── /mcp (Bearer OPS_TOKEN) ◀── tool calls: get_event … complete_event ──┘
                       │
                packages/core: tools, playbooks, forecasting, providers ──▶ SQLite
```

- **TypeScript monorepo.** Domain logic in `packages/core`; the two APIs are thin Hono servers;
  the two front ends are Vite + React (the console uses the design system in `packages/ui`).
- **Webhooks.** Producers sign events (HMAC-SHA256 with a timestamp). Ingress is idempotent. The
  outbox moves events through pending → dispatched → running → completed/failed, with retries,
  backoff, per-routine rate limits within Grok Bot's limits, and re-dispatch of stalled runs.
  Only changes that matter to a customer start a run.
- **Audit.** Every tool call is recorded with who made it (Grok Bot, the stand-in, the monitor or a
  supervisor) and the event it belongs to. The console is built from those records, so it shows
  what actually happened.
- **Judgment vs facts.** Grok Bot interprets, chooses and writes. Prices, history and forecasts
  come from deterministic code: forecasts use a statistical sale model (`sale-renewal-1`) over
  stored price history, and the console scores them against what prices actually did.
- **Real data, free sources.** Shopify brand storefronts (public product JSON), the Steam store,
  the CheapShark API, and schema.org data from customer-submitted links. A sandbox market with a
  simulated year of history exists for demos; it's labeled "Simulated" everywhere.
- **Stand-in.** Until Grok Bot is connected (`GROK_BOT_MODE=inprocess`), a labeled stand-in runs
  the same playbooks with the same tools, so the product works in development. Both apps say
  which operator is running.

More detail: `docs/ARCHITECTURE.md`. Demo script and video: `docs/DEMO.md`, `demo/README.md`.
