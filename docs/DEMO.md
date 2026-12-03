# Demo runbook

A 5-minute walkthrough that shows both Grok Bot workflows, the customer site and the supervisor
console. Do the setup the day before; the first catalog import and the Grok Bot connection are
the slow parts.

## Setup

1. `npm install`, `cp .env.example .env`, `npm run dev` (see README). Let the real catalog import
   (about 20 seconds).
2. Connect Grok Bot: open the console at http://localhost:5174 → **Grok Bot → Connection &
   playbooks** and follow the checklist (tunnel, connector, two routines, `GROK_BOT_MODE=webhook`).
   Use **Check from outside** and **Send a test workflow** to confirm Grok Bot picks work up.
   Without this, the labeled stand-in runs the workflows instead, which works but isn't Grok Bot.
3. Turn on the sandbox market so forecasts and price movements can be shown live. Real retailers
   only have the history DealWatch has recorded since you started it, and forecasts need three
   weeks of it. In `.env`:

   ```bash
   SANDBOX_MARKET=on
   SIM_SPEED=1440        # simulated prices move a day per real minute
   ```

   Sandbox products are fictional retailers with a year of simulated history, marked
   "Simulated" everywhere. Say so in the demo. Set `SANDBOX_MARKET=off` afterwards to remove them.
4. Restart, sign up on the customer site (http://localhost:5173), and keep both apps open side by
   side.

## Video

`npm run demo:video` records a one-minute 1080p video of the two workflows, with captions and music, to
`demo/out/dealwatch-demo.mp4` (see `demo/README.md`). Record it after connecting Grok Bot so the
workflows on screen are Grok Bot's.

## Script

**1. The problem (customer site, home).** Real prices from real stores: point at the live price
drops and the "products tracked / retailers / last price check" figures.

**2. Workflow 1: a link.** Paste a Steam or Shopify product link (for example a Keychron keyboard
page) into the search box. The request page shows progress. In the console, **Workflows** shows
the `Customer request` workflow; open it to show each tool call Grok Bot made.

**3. Workflow 1: an intention.** Type "Wireless gaming mouse under 60 g for less than $80" and
create the watchlist. Show the watchlist: how it was understood (requirements, budget), products
that fit with why, and the ones just over budget that are tracked in case they go on sale. Edit a
requirement (remove "wireless") and show it re-check.

**4. Prediction.** Open a sandbox product (for example Sony WH-1000XM5): price history with the
8-week forecast band, the weekly sale outlook, and the buy-or-wait advice with its reasons. Track
it with a target price. In the console, **Forecasts** shows how the model scores against what
prices actually did (backtest and calibration).

**5. Workflow 2: the market moves.** In the console Overview, click **Check prices now**. The
monitor records new prices; changes that matter to someone (a tracked product dropping, a new
product that fits a watchlist, a restock) become `Market` workflows. Open one to show Grok Bot
refreshing the forecast, finding affected customers and deciding whether to alert them. The alert
appears under **Alerts** on the customer site.

**6. Oversight.** **Live activity** is every operation as it happens, labeled by who did it. Any
workflow can be re-run from its page.

## If something goes wrong

- A workflow stays "dispatched": Grok Bot didn't start it. Check the routine's webhook URL and key
  in `.env`, and that the connector's tools are allowed automatically. It's re-sent after
  `STALL_MINUTES`; you can also re-run it from its page.
- No market workflows after a price check: changes only become workflows when they matter to a
  customer. Track a sandbox product or create a watchlist first, then check prices again.
