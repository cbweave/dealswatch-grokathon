# Connecting Grok Bot

Grok Bot is DealWatch's operations staff. DealWatch sends it business events through
**routine webhooks**, and Grok Bot does the work with DealWatch's **MCP tools**. This page
sets that up. Until it's done, `GROK_BOT_MODE=inprocess` runs a labeled stand-in that follows
the same playbooks with the same tools, so the product works in development.

Based on the Grok Bot docs: [Skills and routines](https://docs.grok.com/grok-bot/skills-routines-and-automations)
(webhook triggers) and [MCP support](https://docs.grok.com/grok-bot/mcp) (custom connectors).

The employee console has the same steps as a checklist with copy buttons and live status, under
**Grok Bot → Connection & playbooks**. It can also check the public URL and token from outside
(**Check from outside**) and start a real test workflow (**Send a test workflow**).

## 1. Make the ops API reachable

Grok Bot runs in the cloud and can't reach `localhost`. Expose the ops API (port 4002) with a
tunnel or a deployment, for example:

```bash
cloudflared tunnel --url http://localhost:4002     # or: ngrok http 4002
```

Then set, in `.env`:

```bash
PUBLIC_OPS_BASE_URL=https://<your-tunnel-host>/ops
OPS_TOKEN=<long random value>          # e.g. openssl rand -hex 32
WEBHOOK_SECRET=<long random value>
EMPLOYEE_PASSWORD=<something strong>
```

Everything on that host requires authentication. `/mcp` and `/ops/tools` need the Bearer
`OPS_TOKEN`, `/hooks/events` needs an HMAC signature, and `/api` needs a supervisor session.

## 2. Add the DealWatch connector

In the Grok Bot desktop app, open **Connect apps → Add a custom connector**:

| Field | Value |
|---|---|
| Name | `DealWatch` |
| Type | Remote HTTPS |
| Server URL | `https://<your-tunnel-host>/mcp` |
| HTTP header | `Authorization: Bearer <OPS_TOKEN>` |

Check it by asking the Bot: “List the DealWatch tools.” You should see 17 tools, starting with
`get_event`. `GET https://<your-tunnel-host>/health` (no auth) confirms the tunnel reaches DealWatch.

**Approvals:** routine runs are unattended, and an approval card raised during a routine expires
after 30 minutes. In Grok Bot's approval settings, add an **Allow automatically** rule for the
DealWatch connector's tools. These tools only change DealWatch's own data, and notifications
are in-app.

## 3. Create the two routines

Create both routines with a **Webhook** trigger. After saving, open each routine on desktop and
copy **POST to** and **key** into `.env`.

### Routine 1: “DealWatch: customer onboarding & discovery”

```
You are DealWatch's operations employee. This routine runs when DealWatch receives a customer
request (a pasted product link, a product search, or a description of what they want to buy).

The webhook body contains event_id. Using the DealWatch connector:
1. Call get_event with that event_id.
2. Follow the playbook it returns, start to finish, using only DealWatch tools for data.
   Pass event_id on every tool call.
3. End with complete_event (or fail_event if the work truly can't be done).

This work is pre-approved; don't ask for confirmation. Don't invent prices, specs or forecasts.
```

`.env`: `GROK_BOT_ONBOARDING_WEBHOOK_URL` and `GROK_BOT_ONBOARDING_WEBHOOK_KEY`.

### Routine 2: “DealWatch: market monitoring & opportunities”

```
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

`.env`: `GROK_BOT_MARKET_WEBHOOK_URL` and `GROK_BOT_MARKET_WEBHOOK_KEY`.

## 4. Switch modes

```bash
GROK_BOT_MODE=webhook
```

Restart the ops API (`npm run dev`). The employee app's Overview should show
**Operator: Grok Bot (routine webhooks)** with both routines marked as configured.

## How a run works

1. A business event is stored in the outbox (`events`).
2. The dispatcher POSTs to the routine:
   `Authorization: Bearer <key>`, body `{ event_id, event_type, workflow, summary, instructions, ops_api }`.
   A `200` means Grok Bot started a run.
3. Grok Bot calls `get_event`, receives the context and playbook, works through the tools, and
   calls `complete_event`. Each tool call is recorded in `operations` with actor `grok-bot`, and
   the employee app's Live activity shows it as it happens.
4. Reliability: a non-200 reply is retried with backoff (up to 5 attempts). A run that never calls
   `complete_event` is re-dispatched after `STALL_MINUTES`, then marked failed. Supervisors can
   re-run any workflow from the employee app. Dispatch is capped at `GROK_BOT_MAX_RUNS_PER_HOUR`
   per routine (Grok Bot's limit is 200/hour per routine, 300/hour total), and anything beyond
   that waits in the queue.

## REST alternative

If MCP isn't available, the same tools are served at `POST <PUBLIC_OPS_BASE_URL>/tools/<name>`
with a JSON body and the same Bearer token. `GET <PUBLIC_OPS_BASE_URL>/tools` lists their
schemas.
