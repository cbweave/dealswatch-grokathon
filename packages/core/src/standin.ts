/**
 * In-process stand-in executor (GROK_BOT_MODE=inprocess).
 *
 * Runs the same playbooks through the same tools as Grok Bot so the system works end to end
 * before Grok Bot is connected (or when a tunnel isn't available). It is deliberately simple:
 * intent interpretation is a keyword parser, not AI judgment. Everything it does is recorded
 * with actor "inprocess" and labeled as the stand-in in both applications.
 */
import { callTool } from "./tools.ts";
import { getEvent } from "./events.ts";
import { CATEGORIES } from "./categories.ts";
import type { Constraint, WatchlistSpec } from "./types.ts";
import { money } from "./util.ts";
import { searchTermsFromUrl } from "./urlterms.ts";

type Any = any;

export async function runStandIn(eventId: string): Promise<void> {
  const ev = getEvent(eventId);
  if (!ev) return;
  const call = (name: string, args: Record<string, unknown> = {}) => callTool(name, { ...args, event_id: eventId }, { actor: "inprocess", eventId });
  try {
    const started: Any = await call("get_event");
    if (started.already_done) return;
    const ctx = started.context;
    switch (ev.type) {
      case "request.submitted":
        await onboarding(call, ctx);
        break;
      case "watchlist.requirements_changed":
        await watchlistUpdate(call, ctx);
        break;
      case "price.changed":
        await priceChanged(call, ctx);
        break;
      case "stock.changed":
        await stockChanged(call, ctx);
        break;
      case "product.discovered":
        await productDiscovered(call, ctx);
        break;
      default:
        await call("complete_event", { summary: "Recorded; no action required." });
    }
  } catch (err) {
    try {
      await call("fail_event", { reason: (err as Error).message, retryable: false });
    } catch {
      // already logged
    }
  }
}

type Call = (name: string, args?: Record<string, unknown>) => Promise<unknown>;

async function onboarding(call: Call, ctx: Any) {
  const req = ctx.request;
  if (req.kind === "url") {
    let resolved: Any;
    try {
      resolved = await call("resolve_product_url", { url: req.input });
    } catch (err) {
      // Can't read that store: identify the product from the link and look for it where we can track it.
      const why = (err as Error).message;
      const terms = searchTermsFromUrl(req.input);
      // Brand and model words (the first few) must appear in a result's name for it to count as the same product.
      const key = (terms ?? "").toLowerCase().split(" ").slice(0, 3);
      const relevant = (r: Any) => key.filter((w) => r.name.toLowerCase().includes(w)).length >= Math.min(2, key.length);
      let found: Any[] = [];
      if (terms) {
        found = ((await call("search_catalog", { query: terms, limit: 12 })) as Any).results.filter(relevant);
        if (!found.length) found = ((await call("search_catalog", { query: terms, include_external: true, limit: 12 })) as Any).results.filter(relevant);
      }
      const ids = found.slice(0, 6).map((p: Any) => p.product_id);
      await call("record_request_result", {
        request_id: req.id,
        product_ids: ids,
        headline: ids.length
          ? `${why} Here's what matches "${terms}" at stores DealWatch can track. Pick the one you meant to follow its price.`
          : `${why} Try a link from another store, or describe what you want and DealWatch will watch for it.`,
      });
      await call("complete_event", {
        summary: ids.length ? `Couldn't read the link (${why}); offered ${ids.length} matches for "${terms}".` : `Could not identify the product: ${why}`,
      });
      return;
    }
    const pid = resolved.product.product_id;
    await call("refresh_prices", { product_id: pid });
    const f: Any = await call("run_forecast", { product_id: pid, target_price_cents: req.target_price_cents ?? undefined });
    if (req.track && ctx.user) await call("create_watch", { user_id: ctx.user.user_id, product_id: pid, target_price_cents: req.target_price_cents ?? undefined });
    await call("record_request_result", {
      request_id: req.id,
      product_ids: [pid],
      headline: f.headline || `Found ${resolved.product.name}.`,
      recommendation: f.recommendation,
    });
    await call("complete_event", { summary: `Identified ${resolved.product.name}; forecast ${f.recommendation}.${req.track ? " Tracking started." : ""}` });
    return;
  }
  if (req.kind === "search") {
    const r: Any = await call("search_catalog", { query: req.input, include_external: true, limit: 5 });
    const top = r.results.slice(0, 3);
    for (const p of top) await call("run_forecast", { product_id: p.product_id });
    await call("record_request_result", {
      request_id: req.id,
      product_ids: top.map((p: Any) => p.product_id),
      headline: top.length ? `Found ${top.length} product${top.length > 1 ? "s" : ""} matching "${req.input}".` : `No products found for "${req.input}" yet.`,
    });
    await call("complete_event", { summary: `Search "${req.input}": ${top.length} result(s).` });
    return;
  }
  // intent
  await interpretAndBuild(call, ctx.watchlist, req.id);
}

async function interpretAndBuild(call: Call, watchlist: Any, requestId: string | null, keepSpec = false) {
  let spec: WatchlistSpec;
  if (keepSpec && watchlist.spec) spec = watchlist.spec;
  else {
    await call("list_categories");
    spec = parseIntent(watchlist.prompt);
  }
  await call("save_watchlist_spec", { watchlist_id: watchlist.watchlist_id, spec, title: titleFor(spec, watchlist.prompt) });
  const evals: Any = await call("evaluate_candidates", { watchlist_id: watchlist.watchlist_id });
  // Best few in budget plus a few just over it (they may go on sale); one variant per product family.
  const seen = new Set<string>();
  const firstOfFamily = (e: Any) => {
    const k = e.family_key ?? e.product_id;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  };
  const fitting = evals.evaluations.filter((e: Any) => e.status !== "rejected").filter(firstOfFamily);
  const inBudget = fitting.filter((e: Any) => e.status === "match").length;
  const keep = [...fitting.filter((e: Any) => e.status === "match").slice(0, 8), ...fitting.filter((e: Any) => e.status === "over_budget").slice(0, 4)];
  const drop = evals.evaluations.filter((e: Any) => e.status === "rejected" && e.current_status && e.current_status !== "rejected");
  const candidates = [
    ...keep.map((e: Any) => ({
      product_id: e.product_id,
      status: e.status,
      rationale: rationaleFor(e, spec.budget_cents),
    })),
    ...drop.map((e: Any) => ({ product_id: e.product_id, status: "rejected", rationale: `No longer fits: ${e.failed.join("; ")}` })),
  ];
  if (candidates.length) await call("update_watchlist_candidates", { watchlist_id: watchlist.watchlist_id, candidates });
  for (const e of keep) await call("run_forecast", { product_id: e.product_id, target_price_cents: spec.budget_cents ?? undefined });
  const matches = keep.filter((e: Any) => e.status === "match");
  const best = matches[0];
  const headline = spec.category === "other"
    ? "DealWatch couldn't tell what kind of product you're after. Edit your request to name it (for example “wireless headphones under $200”)."
    : !keep.length
    ? "No products currently meet every requirement. DealWatch will keep watching for new ones."
    : best
      ? `${inBudget} product${inBudget > 1 ? "s" : ""} fit${inBudget > 1 ? "" : "s"} your budget${inBudget > matches.length ? ` (tracking the top ${matches.length})` : ""}; best fit: ${best.name} at ${money(best.price_cents)}.${keep.length > matches.length ? ` Also watching ${keep.length - matches.length} just over budget.` : ""}`
      : `${keep.length} product${keep.length > 1 ? "s" : ""} fit${keep.length > 1 ? "" : "s"} but ${keep.length > 1 ? "are" : "is"} over budget today. DealWatch is tracking them for sales.`;
  if (requestId) await call("record_request_result", { request_id: requestId, product_ids: keep.map((e: Any) => e.product_id), headline });
  await call("complete_event", { summary: `Interpreted "${watchlist.prompt}" as: ${spec.summary}. ${headline}` });
}

function rationaleFor(e: Any, budget: number | null | undefined): string {
  const fit = e.fit ? `${e.fit}. ` : "Meets every requirement. ";
  if (budget == null || e.price_cents == null) return fit.trim();
  const diff = Math.abs(budget - e.price_cents);
  return e.status === "match"
    ? `${fit}${diff < 100 ? "Right at" : `${money(diff)} under`} budget.`
    : `${fit}${money(diff)} over budget; tracked in case it goes on sale.`;
}

async function watchlistUpdate(call: Call, ctx: Any) {
  await interpretAndBuild(call, ctx.watchlist, ctx.request?.id ?? null, Boolean(ctx.spec_provided));
}

async function priceChanged(call: Call, ctx: Any) {
  const pid = ctx.product_id;
  await call("run_forecast", { product_id: pid });
  const aff: Any = await call("find_affected", { product_id: pid, previous_price_cents: ctx.previous_price_cents });
  const o = aff.opportunity;
  let notified = 0;
  for (const w of aff.watches) {
    let kind: string | null = null;
    let title = "";
    if (w.target_reached) {
      kind = "target_reached";
      title = `${o.product.name} hit your target: ${money(o.price_cents)}`;
    } else if (o.is_new_low) {
      kind = "historical_low";
      title = `${o.product.name} is at its lowest recorded price`;
    } else if (w.notify_any_drop && o.drop_pct != null && o.drop_pct >= w.prefs.minDropPct) {
      kind = "price_drop";
      title = `${o.product.name} dropped ${Math.round(o.drop_pct * 100)}%`;
    }
    if (!kind) continue;
    const r: Any = await call("send_notification", {
      user_id: w.user_id,
      kind,
      title,
      body: opportunityBody(o),
      product_id: pid,
      price_cents: o.price_cents,
    });
    if (r.sent) notified++;
  }
  for (const wl of aff.watchlists) {
    const ev = wl.evaluation;
    if (ev.status !== (wl.current_candidate_status ?? "rejected")) {
      await call("update_watchlist_candidates", {
        watchlist_id: wl.watchlist_id,
        candidates: [{ product_id: pid, status: ev.status, rationale: ev.status === "rejected" ? `No longer fits: ${ev.failed.join("; ")}` : "Price change re-evaluated against your requirements." }],
      });
    }
    const becameAffordable = ev.status === "match" && wl.current_candidate_status === "over_budget";
    const newlyQualifies = ev.status === "match" && !wl.current_candidate_status;
    if (becameAffordable || newlyQualifies || (ev.status === "match" && o.is_new_low)) {
      const r: Any = await call("send_notification", {
        user_id: wl.user_id,
        kind: becameAffordable ? "target_reached" : newlyQualifies ? "new_match" : "historical_low",
        title: becameAffordable ? `${o.product.name} is now within your ${dollars(wl.budget_cents)} budget` : `${o.product.name} for "${wl.title}"`,
        body: opportunityBody(o),
        product_id: pid,
        watchlist_id: wl.watchlist_id,
        price_cents: o.price_cents,
      });
      if (r.sent) notified++;
    }
  }
  const change = o.drop_pct != null ? `${o.drop_pct > 0 ? "down" : "up"} ${Math.abs(Math.round(o.drop_pct * 100))}%` : "changed";
  await call("complete_event", {
    summary: `${o.product.name} ${change} to ${money(o.price_cents)}. ${aff.watches.length} watch(es), ${aff.watchlists.length} watchlist(s) checked; ${notified} notification(s) sent.`,
  });
}

async function stockChanged(call: Call, ctx: Any) {
  const pid = ctx.product_id;
  let notified = 0;
  if (ctx.in_stock) {
    const aff: Any = await call("find_affected", { product_id: pid });
    for (const w of aff.watches) {
      if (w.target_price_cents != null && !w.target_reached) continue;
      const r: Any = await call("send_notification", {
        user_id: w.user_id,
        kind: "back_in_stock",
        title: `${aff.opportunity.product.name} is back in stock`,
        body: `Available again at ${aff.opportunity.retailer} for ${money(aff.opportunity.price_cents)}.`,
        product_id: pid,
        price_cents: aff.opportunity.price_cents,
      });
      if (r.sent) notified++;
    }
  }
  await call("complete_event", { summary: `Stock ${ctx.in_stock ? "returned" : "ran out"} at ${ctx.retailer}; ${notified} notification(s).` });
}

async function productDiscovered(call: Call, ctx: Any) {
  const pid = ctx.product_id;
  await call("get_product", { product_id: pid });
  await call("run_forecast", { product_id: pid });
  const aff: Any = await call("find_affected", { product_id: pid });
  let added = 0;
  let notified = 0;
  for (const wl of aff.watchlists) {
    if (wl.evaluation.status === "rejected" || wl.current_candidate_status) continue;
    await call("update_watchlist_candidates", {
      watchlist_id: wl.watchlist_id,
      candidates: [{ product_id: pid, status: wl.evaluation.status, rationale: "Newly released product that meets your requirements." }],
    });
    added++;
    const better = wl.best_other_match && wl.evaluation.fit_score > wl.best_other_match.fit_score;
    const r: Any = await call("send_notification", {
      user_id: wl.user_id,
      kind: better ? "better_alternative" : "new_match",
      title: `New for "${wl.title}": ${aff.opportunity.product.name}`,
      body: `${aff.opportunity.product.name} just became available at ${money(aff.opportunity.price_cents)}${wl.evaluation.status === "over_budget" ? " (over budget for now; DealWatch will watch for a sale)" : " and meets your requirements"}.`,
      product_id: pid,
      watchlist_id: wl.watchlist_id,
      price_cents: aff.opportunity.price_cents,
    });
    if (r.sent) notified++;
  }
  await call("complete_event", { summary: `New product ${aff.opportunity.product.name}: added to ${added} watchlist(s), ${notified} notification(s).` });
}

function opportunityBody(o: Any): string {
  const parts = [`Now ${money(o.price_cents)} at ${o.retailer}`];
  if (o.below_regular_pct != null && o.below_regular_pct > 0.03) parts[0] += `, ${Math.round(o.below_regular_pct * 100)}% below its regular price`;
  parts[0] += ".";
  if (o.is_new_low) parts.push("That's the lowest price DealWatch has recorded.");
  else if (o.forecast?.headline) parts.push(o.forecast.headline);
  return parts.join(" ");
}

function dollars(cents: number): string {
  return money(cents).replace(/\.00$/, "");
}

function titleFor(spec: WatchlistSpec, prompt: string): string {
  const cat = CATEGORIES.find((c) => c.key === spec.category);
  const noun = cat && cat.key !== "other" ? cat.aliases[0][0].toUpperCase() + cat.aliases[0].slice(1) : null;
  if (!noun) return prompt.length <= 60 ? prompt : `${prompt.slice(0, 57)}…`;
  const parts = spec.must.map((m) => m.label).filter(Boolean).slice(0, 3);
  const budget = spec.budget_cents ? ` under ${money(spec.budget_cents).replace(/\.00$/, "")}` : "";
  return `${noun}${parts.length ? `: ${parts.join(", ")}` : ""}${budget}`.slice(0, 80);
}

/** Keyword interpretation used only by the stand-in. Grok Bot does this with judgment. */
export function parseIntent(prompt: string): WatchlistSpec {
  const text = prompt.toLowerCase();
  const scores = CATEGORIES.filter((c) => c.key !== "other").map((c) => ({
    key: c.key,
    hits: [c.key, ...c.aliases].filter((a) => text.includes(a)).length + (c.key === "gpu" && /\b(rtx|radeon|rx \d|arc b)\b/.test(text) ? 1 : 0),
  }));
  scores.sort((a, b) => b.hits - a.hits);
  const category = scores[0].hits > 0 ? scores[0].key : "other";
  const must: Constraint[] = [];
  const prefer: Constraint[] = [];
  // Budget: prefer "$" amounts; otherwise a bare number not followed by a unit (g, Hz, GB, ...).
  const budgetMatches = [
    ...text.matchAll(/(?:under|below|less than|max(?:imum)?|up to|<|budget(?: of)?|for)\s*(\$)?\s*([\d,]+(?:\.\d+)?)\s*(k\b)?\s*([a-z"%]*)/g),
  ];
  const budget =
    budgetMatches.find((m) => m[1]) ??
    budgetMatches.find((m) => !m[4] || ["dollars", "usd", "bucks"].includes(m[4]));
  let budget_cents: number | null = budget ? Math.round(Number(budget[2].replace(/,/g, "")) * (budget[3] ? 1000 : 1) * 100) : null;
  const num = (re: RegExp) => {
    const m = text.match(re);
    return m ? Number(m[1].replace(/,/g, "")) : null;
  };
  const wireless = /\bwireless\b/.test(text) ? true : /\bwired\b/.test(text) ? false : null;
  if (category === "mouse") {
    const w = num(/(?:under|below|less than|<)\s*(\d+)\s*(?:g|grams)\b/);
    const around = w ? null : num(/(\d{2,3})\s*(?:g|grams)\b/); // "an 80g mouse", "80 g or less"
    if (w) must.push({ attr: "weight_g", op: "<", value: w, label: `under ${w} g` });
    else if (around) must.push({ attr: "weight_g", op: "<=", value: around, label: `${around} g or lighter` });
    else if (/lightweight|light weight|ultralight/.test(text)) must.push({ attr: "weight_g", op: "<=", value: 70, label: "lightweight (70 g or less)" });
    if (wireless != null) must.push({ attr: "wireless", op: "=", value: wireless, label: wireless ? "wireless" : "wired" });
    if (/gaming/.test(text)) prefer.push({ attr: "use", op: "includes", value: ["gaming"], label: "made for gaming" });
    if (/ergonomic/.test(text)) must.push({ attr: "shape", op: "=", value: "ergonomic", label: "ergonomic shape" });
  } else if (category === "monitor") {
    for (const r of ["4k", "1440p", "1080p"]) if (text.includes(r)) must.push({ attr: "resolution", op: "=", value: r, label: r });
    const hz = num(/(\d{2,3})\s*hz/);
    if (hz) must.push({ attr: "refresh_hz", op: ">=", value: hz, label: `${hz} Hz or more` });
    if (/oled/.test(text)) must.push({ attr: "panel", op: "=", value: "OLED", label: "OLED panel" });
    if (/\bips\b/.test(text)) must.push({ attr: "panel", op: "=", value: "IPS", label: "IPS panel" });
    const size = num(/(\d{2}(?:\.\d)?)\s*(?:"|in\b|inch)/);
    if (size) prefer.push({ attr: "size_in", op: ">=", value: size - 0.6, label: `about ${size}"` });
  } else if (category === "laptop") {
    const ram = num(/(\d{1,3})\s*gb\s*(?:of\s*)?(?:ram|memory)/) ?? num(/(\d{1,3})\s*gb/);
    if (ram) must.push({ attr: "ram_gb", op: ">=", value: ram, label: `${ram} GB RAM or more` });
    for (const use of ["engineering", "gaming", "programming", "creative", "travel", "office"])
      if (text.includes(use)) must.push({ attr: "use", op: "includes", value: [use], label: `suited for ${use}` });
    if (/mac\b|macos|macbook/.test(text)) must.push({ attr: "os", op: "=", value: "macOS", label: "macOS" });
  } else if (category === "gpu") {
    const ref = text.match(/(rtx\s*\d{4}\s*(?:ti)?|rx\s*\d{4}\s*(?:xt)?)/);
    const perf: Record<string, number> = { "rtx 5070": 100, "rtx 5070 ti": 121, "rtx 5060 ti": 76, "rx 9070": 106, "rx 9070 xt": 117, "rtx 4070": 80 };
    if (ref && /comparable|similar|like|equivalent|as fast|performance/.test(text)) {
      const key = ref[1].replace(/\s+/g, " ").trim();
      const p = perf[key];
      if (p) must.push({ attr: "perf_index", op: ">=", value: Math.round(p * 0.95), label: `performance comparable to ${key.toUpperCase()}` });
    }
    const vram = num(/(\d{1,2})\s*gb/);
    if (vram) must.push({ attr: "vram_gb", op: ">=", value: vram, label: `${vram} GB VRAM or more` });
  } else if (category === "keyboard") {
    if (/hall[\s-]?effect|magnetic/.test(text)) must.push({ attr: "switch_type", op: "=", value: "hall-effect", label: "Hall effect switches" });
    if (/rapid trigger/.test(text)) must.push({ attr: "rapid_trigger", op: "=", value: true, label: "rapid trigger" });
    if (wireless != null) must.push({ attr: "wireless", op: "=", value: wireless, label: wireless ? "wireless" : "wired" });
    for (const l of ["tkl", "75%", "65%", "60%"]) if (text.includes(l)) must.push({ attr: "layout", op: "=", value: l, label: `${l} layout` });
  } else if (category === "headphones") {
    if (/noise cancel|anc/.test(text)) must.push({ attr: "anc", op: "=", value: true, label: "noise cancelling" });
    if (wireless != null) must.push({ attr: "wireless", op: "=", value: wireless, label: wireless ? "wireless" : "wired" });
    if (/earbud|in-ear/.test(text)) must.push({ attr: "form", op: "=", value: "in-ear", label: "earbuds" });
    if (/over-ear|over ear/.test(text)) must.push({ attr: "form", op: "=", value: "over-ear", label: "over-ear" });
  }
  if (budget_cents != null && budget_cents < 500) budget_cents = null; // "$5" is not a realistic budget parse
  return {
    category,
    summary: prompt.trim().replace(/^find me\s+/i, "").replace(/^(a|an)\s+/i, (m) => m).replace(/^./, (c) => c.toUpperCase()),
    must,
    prefer,
    budget_cents,
    stretch_pct: 0.35,
  };
}
