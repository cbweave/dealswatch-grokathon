/**
 * Background operations run by the ops (employee) backend:
 *  - dispatcher: delivers pending business events to Grok Bot routine webhooks (or the stand-in)
 *  - stall watchdog: re-dispatches runs Grok Bot accepted but never completed
 *  - market monitor: ordinary software that polls providers, stores observations and emits
 *    market events (the webhooks that start workflow 2)
 *  - forecast evaluation: scores matured forecasts against actual prices
 */
import { all, get, getMeta, run, setMeta, tx } from "./db.ts";
import { isAccessoryName } from "./providers/specs.ts";
import { cleanTitle } from "./providers/shopify.ts";
import { executorMode, publicOpsBaseUrl } from "./env.ts";
import {
  backoffIso,
  dispatchesInLastHour,
  dueEvents,
  emitEvent,
  markEvent,
  stalledEvents,
} from "./events.ts";
import { runStandIn } from "./standin.ts";
import { runAs } from "./actor.ts";
import { PROVIDERS, ingestOffer, setIntegrationStatus } from "./providers/index.ts";
import { getListing, getProduct, recordObservation, type ObservationChange } from "./repo.ts";
import { evaluateDueForecasts } from "./forecast.ts";
import type { BusinessEvent, Listing, WatchlistSpec, Workflow } from "./types.ts";
import { evaluateProduct } from "./matching.ts";
import { nowIso } from "./util.ts";

export type RoutineConfig = { url: string; key: string };

export function routineFor(workflow: Workflow): RoutineConfig | null {
  const prefix = workflow === "onboarding" ? "GROK_BOT_ONBOARDING" : "GROK_BOT_MARKET";
  const url = process.env[`${prefix}_WEBHOOK_URL`];
  const key = process.env[`${prefix}_WEBHOOK_KEY`];
  return url && key ? { url, key } : null;
}

export function maxRunsPerHour(): number {
  // Grok Bot allows 200 runs/hour per routine and 300/hour across all routines.
  return Math.min(190, Number(process.env.GROK_BOT_MAX_RUNS_PER_HOUR || "120"));
}

function describe(ev: BusinessEvent): string {
  const p = ev.payload;
  switch (ev.type) {
    case "request.submitted":
      return `Customer request (${p.kind}): ${String(p.input ?? "").slice(0, 200)}`;
    case "watchlist.requirements_changed":
      return `Customer changed watchlist requirements`;
    case "price.changed":
      return `Price change: ${p.product_name} ${p.previous_price_cents} -> ${p.price_cents} cents at ${p.retailer}`;
    case "stock.changed":
      return `Stock change: ${p.product_name} ${p.in_stock ? "back in stock" : "out of stock"} at ${p.retailer}`;
    case "product.discovered":
      return `New product discovered: ${p.product_name}`;
    default:
      return ev.type;
  }
}

let standInQueue: Promise<void> = Promise.resolve();

/** Deliver due events. Returns the number dispatched. */
export async function dispatchOnce(): Promise<number> {
  const mode = executorMode();
  let n = 0;
  for (const ev of dueEvents(10)) {
    if (mode === "inprocess") {
      markEvent(ev.id, { status: "dispatched", executor: "inprocess", dispatched_at: nowIso(), attempts: ev.attempts + 1 });
      standInQueue = standInQueue.then(() => runAs("inprocess", ev.id, () => runStandIn(ev.id)));
      n++;
      continue;
    }
    const routine = routineFor(ev.workflow);
    if (!routine) {
      markEvent(ev.id, { status: "failed", error: `No Grok Bot routine configured for the ${ev.workflow} workflow`, completed_at: nowIso() });
      continue;
    }
    if (dispatchesInLastHour(ev.workflow) >= maxRunsPerHour()) {
      markEvent(ev.id, { next_attempt_at: backoffIso(1) });
      continue;
    }
    const body = JSON.stringify({
      event_id: ev.id,
      event_type: ev.type,
      workflow: ev.workflow,
      summary: describe(ev),
      instructions:
        "Use the DealWatch connector. Call get_event with this event_id and follow the playbook it returns, passing event_id on every call. Finish with complete_event (or fail_event).",
      ops_api: publicOpsBaseUrl(),
    });
    try {
      const res = await fetch(routine.url, {
        method: "POST",
        headers: { authorization: `Bearer ${routine.key}`, "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 200 || res.status === 201 || res.status === 202) {
        markEvent(ev.id, { status: "dispatched", executor: "grok-bot", dispatched_at: nowIso(), attempts: ev.attempts + 1, error: null });
        setIntegrationStatus(`grok-bot:${ev.workflow}`, true, `run started (${res.status})`);
        n++;
      } else {
        const text = (await res.text()).slice(0, 300);
        retryOrFail(ev, `Grok Bot webhook responded ${res.status}: ${text}`);
        setIntegrationStatus(`grok-bot:${ev.workflow}`, false, `webhook ${res.status}: ${text}`);
      }
    } catch (err) {
      retryOrFail(ev, `Grok Bot webhook unreachable: ${(err as Error).message}`);
      setIntegrationStatus(`grok-bot:${ev.workflow}`, false, (err as Error).message);
    }
  }
  return n;
}

function retryOrFail(ev: BusinessEvent, error: string) {
  if (ev.attempts + 1 >= 5) markEvent(ev.id, { status: "failed", error, attempts: ev.attempts + 1, completed_at: nowIso() });
  else markEvent(ev.id, { status: "pending", error, attempts: ev.attempts + 1, next_attempt_at: backoffIso(ev.attempts + 1) });
}

/** Re-dispatch runs that were accepted but never completed. */
export function checkStalled(): number {
  const minutes = Number(process.env.STALL_MINUTES || "30");
  let n = 0;
  for (const ev of stalledEvents(minutes)) {
    if (ev.attempts < 2) {
      markEvent(ev.id, { status: "pending", error: `No completion after ${minutes} min; re-dispatching`, next_attempt_at: nowIso() });
    } else {
      markEvent(ev.id, { status: "failed", error: `No completion after ${ev.attempts} attempts`, completed_at: nowIso() });
      if (typeof ev.payload.request_id === "string") {
        run("UPDATE requests SET status = 'failed', completed_at = ? WHERE id = ? AND status NOT IN ('completed','failed')", nowIso(), ev.payload.request_id);
      }
    }
    n++;
  }
  return n;
}

/**
 * Could this product matter to any customer right now? Only then is a Grok Bot run worth it:
 * a watch on it, a live watchlist candidate, or an active watchlist it could newly fit.
 */
function productHasAudience(productId: string): boolean {
  if (get("SELECT 1 FROM watches WHERE product_id = ? AND active = 1 LIMIT 1", productId)) return true;
  if (
    get(
      "SELECT 1 FROM watchlist_candidates c JOIN watchlists w ON w.id = c.watchlist_id WHERE c.product_id = ? AND w.status = 'active' AND c.status IN ('match','over_budget') LIMIT 1",
      productId,
    )
  )
    return true;
  const product = getProduct(productId);
  if (!product) return false;
  return all<{ id: string; spec: string }>("SELECT id, spec FROM watchlists WHERE status = 'active' AND spec IS NOT NULL").some((w) => {
    const spec = JSON.parse(w.spec) as WatchlistSpec;
    if (spec.category !== product.category) return false;
    const dismissed = get("SELECT 1 FROM watchlist_candidates WHERE watchlist_id = ? AND product_id = ? AND status = 'dismissed'", w.id, productId);
    return !dismissed && evaluateProduct(product, spec).status !== "rejected";
  });
}

/**
 * Price increases never start a Grok Bot run, but a candidate's budget status is a fact that must
 * stay true: move "match" to "over_budget" (or out of range) so later drops are recognized as
 * opportunities. Judgment-based statuses (rejected by Grok Bot, dismissed) are left alone.
 */
function refreshBudgetStatuses(productId: string): number {
  const product = getProduct(productId);
  if (!product) return 0;
  let n = 0;
  const rows = all<{ watchlist_id: string; status: string; spec: string }>(
    `SELECT c.watchlist_id, c.status, w.spec FROM watchlist_candidates c JOIN watchlists w ON w.id = c.watchlist_id
     WHERE c.product_id = ? AND c.status IN ('match','over_budget') AND w.spec IS NOT NULL`,
    productId,
  );
  for (const r of rows) {
    const ev = evaluateProduct(product, JSON.parse(r.spec) as WatchlistSpec);
    if (ev.status === r.status) continue;
    const rationale = ev.status === "rejected" ? "Price rose too far above budget; will return if it drops." : "Price rose above budget; watching for a sale.";
    run(
      "UPDATE watchlist_candidates SET status = ?, rationale = ?, checks = ?, updated_at = ? WHERE watchlist_id = ? AND product_id = ?",
      ev.status,
      rationale,
      JSON.stringify(ev.checks),
      nowIso(),
      r.watchlist_id,
      productId,
    );
    n++;
  }
  if (n) {
    run(
      "INSERT INTO operations (event_id, actor, tool, input, summary, ok, created_at) VALUES (NULL, 'monitor', 'refresh_budget_status', ?, ?, 1, ?)",
      JSON.stringify({ product_id: productId }),
      `${product.name}: price rose; ${n} watchlist candidate(s) moved out of budget`,
      nowIso(),
    );
  }
  return n;
}

/** Price/stock change -> market event, if it could matter to a customer. */
export async function marketEventFor(c: ObservationChange): Promise<"emitted" | "ignored"> {
  if (c.price_changed && c.previous_price_cents != null && c.price_cents > c.previous_price_cents) refreshBudgetStatuses(c.listing.product_id);
  const product = getProduct(c.listing.product_id);
  if (!product || !productHasAudience(product.id)) return "ignored";
  const base = {
    product_id: product.id,
    product_name: product.name,
    listing_id: c.listing.id,
    retailer: c.listing.retailer_name,
    condition: c.listing.condition,
    sandbox_data: product.is_sandbox,
  };
  if (c.stock_changed && c.in_stock) {
    await emitEvent({
      type: "stock.changed",
      source: "monitor",
      payload: { ...base, in_stock: true, price_cents: c.price_cents },
      dedupe_key: `stock:${c.listing.id}:${c.listing.last_changed_at}`,
    });
    return "emitted";
  }
  if (c.price_changed && c.previous_price_cents != null && c.price_cents < c.previous_price_cents) {
    const drop = 1 - c.price_cents / c.previous_price_cents;
    const targetHit = get(
      "SELECT 1 FROM watches WHERE product_id = ? AND active = 1 AND target_price_cents >= ? LIMIT 1",
      product.id,
      c.price_cents,
    );
    if (drop < 0.03 && !targetHit) return "ignored";
    await emitEvent({
      type: "price.changed",
      source: "monitor",
      payload: { ...base, previous_price_cents: c.previous_price_cents, price_cents: c.price_cents, drop_pct: Math.round(drop * 1000) / 1000 },
      dedupe_key: `price:${c.listing.id}:${c.listing.last_changed_at}:${c.price_cents}`,
    });
    return "emitted";
  }
  return "ignored";
}

export type MonitorReport = { polled: number; changed: number; emitted: number; discovered: number; errors: string[] };

let monitorRunning = false;

/** One market sweep: discovery + polling due listings. */
export async function monitorOnce(): Promise<MonitorReport> {
  const report: MonitorReport = { polled: 0, changed: 0, emitted: 0, discovered: 0, errors: [] };
  if (monitorRunning) return report;
  monitorRunning = true;
  try {
    await runAs("monitor", null, async () => {
      for (const provider of PROVIDERS) {
        if (!provider.enabled() || !provider.discover) continue;
        const metaKey = `discovered_at:${provider.key}`;
        const last = getMeta(metaKey);
        if (last && Date.now() - Date.parse(last) < (provider.discoverEveryMinutes ?? 0) * 60_000) continue;
        try {
          const knownRetailers = new Set(all<{ retailer_id: string }>("SELECT DISTINCT retailer_id FROM listings").map((r) => r.retailer_id));
          for (const offer of await provider.discover()) {
            const r = await ingestOffer(offer, provider);
            // A retailer's first scan imports its existing catalog; only later additions are news.
            if (r.createdProduct && knownRetailers.has(offer.retailer.id)) {
              report.discovered++;
              await emitEvent({
                type: "product.discovered",
                source: "monitor",
                payload: { product_id: r.product.id, product_name: r.product.name, category: r.product.category, sandbox_data: r.product.is_sandbox },
                dedupe_key: `discovered:${r.product.id}`,
              });
              report.emitted++;
            }
          }
          setMeta(metaKey, nowIso());
        } catch (err) {
          report.errors.push(`${provider.key} discovery: ${(err as Error).message}`);
        }
      }
      const rows = all<{ id: string; last_checked_at: string | null; provider: string }>(
        `SELECT l.id, l.last_checked_at, r.provider FROM listings l JOIN retailers r ON r.id = l.retailer_id WHERE l.active = 1`,
      );
      const failures = new Map<string, number>();
      for (const provider of PROVIDERS) {
        if (!provider.enabled()) continue;
        const due = rows
          .filter((r) => r.provider === provider.key && (!r.last_checked_at || Date.now() - Date.parse(r.last_checked_at) >= provider.pollEveryMinutes * 60_000))
          .map((r) => getListing(r.id) as Listing);
        if (!due.length) continue;
        let results: Map<string, Awaited<ReturnType<typeof provider.poll>>>;
        try {
          if (provider.pollMany) results = await provider.pollMany(due);
          else {
            // One at a time: these hit retailer sites directly.
            results = new Map();
            for (const l of due) results.set(l.id, await provider.poll(l).catch(() => null));
          }
        } catch (err) {
          failures.set(provider.key, due.length);
          report.errors.push(`${provider.key} poll: ${(err as Error).message}`);
          continue;
        }
        for (const listing of due) {
          const r = results.get(listing.id);
          report.polled++;
          if (!r) {
            failures.set(provider.key, (failures.get(provider.key) ?? 0) + 1);
            continue;
          }
          const c = recordObservation(listing.id, r.price_cents, r.in_stock, provider.key, { synthetic: provider.key === "sandbox" });
          if (c.price_changed || c.stock_changed) {
            report.changed++;
            if ((await marketEventFor(c)) === "emitted") report.emitted++;
          }
        }
      }
      for (const p of PROVIDERS.filter((x) => x.enabled())) {
        const f = failures.get(p.key) ?? 0;
        setIntegrationStatus(p.key, f === 0, f === 0 ? "monitor sweep ok" : `${f} poll failure(s) in last sweep`);
      }
      evaluateDueForecasts();
    });
    setIntegrationStatus("monitor", report.errors.length === 0, `polled ${report.polled}, changed ${report.changed}, emitted ${report.emitted}`);
    setMeta("monitor_last_run", JSON.stringify({ at: nowIso(), ...report, errors: report.errors.slice(0, 5) }));
  } finally {
    monitorRunning = false;
  }
  return report;
}

export function monitorLastRun(): Record<string, unknown> | null {
  const v = getMeta("monitor_last_run");
  return v ? JSON.parse(v) : null;
}

/**
 * Applies catalog rules that changed after products were imported: accessories and merchandise
 * leave the browsable categories, store taglines are dropped from names, and refurbished items
 * are marked as such. Prices and history are untouched.
 */
export function tidyCatalog(): { retired: number; renamed: number; refurbished: number } {
  let retired = 0;
  let renamed = 0;
  tx(() => {
    for (const p of all<{ id: string; name: string }>("SELECT id, name FROM products WHERE source = 'shopify' AND category != 'other'")) {
      if (isAccessoryName(p.name)) retired += Number(run("UPDATE products SET category = 'other' WHERE id = ?", p.id).changes);
    }
    for (const p of all<{ id: string; name: string }>("SELECT id, name FROM products WHERE source = 'shopify' AND instr(name, ' | ') > 0")) {
      renamed += Number(run("UPDATE products SET name = ?, model = ? WHERE id = ?", cleanTitle(p.name), cleanTitle(p.name), p.id).changes);
    }
  });
  const refurbished = Number(run(
    `UPDATE listings SET condition = 'refurbished' WHERE condition = 'new' AND product_id IN
       (SELECT id FROM products WHERE source = 'shopify' AND (name LIKE '%refurbished%' OR name LIKE '%renewed%'))`,
  ).changes);
  if (retired + renamed + refurbished) console.log(`Catalog tidy: ${retired} accessories hidden, ${renamed} names cleaned, ${refurbished} marked refurbished`);
  return { retired, renamed, refurbished };
}

export function startOpsLoops(): () => void {
  tidyCatalog();
  // In-process stand-in work lives in memory; anything it hadn't finished before a restart is re-queued.
  const requeued = run(
    "UPDATE events SET status = 'pending', next_attempt_at = NULL, error = 'Re-queued after restart' WHERE executor = 'inprocess' AND status IN ('dispatched','running')",
  ).changes;
  if (requeued) console.log(`Re-queued ${requeued} unfinished stand-in workflow(s)`);
  const timers: NodeJS.Timeout[] = [];
  let dispatching = false;
  timers.push(
    setInterval(async () => {
      if (dispatching) return;
      dispatching = true;
      try {
        await dispatchOnce();
        checkStalled();
      } catch (err) {
        console.error("dispatcher:", err);
      } finally {
        dispatching = false;
      }
    }, 2000),
  );
  const monitorSec = Number(process.env.MONITOR_INTERVAL_SEC || "300");
  if (monitorSec > 0) {
    const tick = () => monitorOnce().catch((err) => console.error("monitor:", err));
    timers.push(setInterval(tick, monitorSec * 1000));
    setTimeout(tick, 5000);
  }
  return () => timers.forEach(clearInterval);
}

/** Wait for the in-process stand-in queue to drain (tests). */
export function standInIdle(): Promise<void> {
  return standInQueue;
}
