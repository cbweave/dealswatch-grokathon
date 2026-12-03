/**
 * DealWatch business capabilities. These are the only way Grok Bot changes business data.
 * Exposed to Grok Bot over MCP (/mcp) and REST (/ops/tools/:name), and used by the in-process
 * stand-in. Every call is recorded in `operations`.
 */
import { all, get, run, tx } from "./db.ts";
import { currentActor, currentEventId, runAs, type Actor } from "./actor.ts";
import { CATEGORIES, attrDef, categoryDef } from "./categories.ts";
import { evaluateProduct, validateSpec } from "./matching.ts";
import { dailySeries, forecastBrief, generateForecast, historyStats, latestForecast, type ForecastResult } from "./forecast.ts";
import { getEvent, markEvent, backoffIso } from "./events.ts";
import { PLAYBOOKS } from "./playbooks.ts";
import {
  bestOffer,
  getProduct,
  getUser,
  listingsForProduct,
  mapProduct,
  recordObservation,
} from "./repo.ts";
import { providerFor, resolveUrl, searchProviders, setIntegrationStatus } from "./providers/index.ts";
import type { CandidateStatus, NotificationKind, Product, SpecValue, WatchlistSpec } from "./types.ts";
import { id, money, nowIso } from "./util.ts";

export type JsonSchema = Record<string, unknown>;

export type ToolContext = { actor: Actor; eventId: string | null };

export type ToolDef<A = any, R = any> = {
  name: string;
  description: string;
  input: JsonSchema;
  /** Requires event_id (the event lifecycle tools). */
  needsEvent?: boolean;
  /**
   * Changes nothing, so read-only keys may call it. A function decides per call
   * (search_catalog only writes when it imports from external stores).
   */
  readOnly?: boolean | ((args: A) => boolean);
  /** Customer-facing wording of this step (shown on the request progress page). */
  customerLabel?: string;
  handler: (args: A, ctx: ToolContext) => Promise<R> | R;
  summarize?: (args: A, result: R) => string;
};

export class ToolError extends Error {}

const TOOLS = new Map<string, ToolDef>();
function tool<A, R>(def: ToolDef<A, R>) {
  TOOLS.set(def.name, def as ToolDef);
}

const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });
const constraintSchema = {
  type: "object",
  properties: {
    attr: str("Attribute key from list_categories"),
    op: { type: "string", enum: ["<=", ">=", "<", ">", "=", "!=", "in", "includes"] },
    value: { description: "number, string, boolean, or array of strings" },
    label: str("Customer-facing wording, e.g. 'under 60 g'"),
  },
  required: ["attr", "op", "value"],
};
const specSchema = {
  type: "object",
  properties: {
    category: str("Category key"),
    summary: str("One sentence restating the customer's intention"),
    must: { type: "array", items: constraintSchema },
    prefer: { type: "array", items: constraintSchema },
    budget_cents: { type: ["integer", "null"] },
    stretch_pct: { type: "number", description: "0..1, how far over budget to keep tracking" },
    reference_product_id: { type: ["string", "null"] },
    keywords: { type: "array", items: { type: "string" } },
  },
  required: ["category", "summary", "must", "prefer", "budget_cents", "stretch_pct"],
};

export function listTools(): ToolDef[] {
  return [...TOOLS.values()];
}

const isReadOnly = (t: ToolDef, args: Record<string, unknown> = {}) => (typeof t.readOnly === "function" ? t.readOnly(args) : Boolean(t.readOnly));

/** Tool schemas for MCP/REST. With readOnly, only tools that can't change anything are listed. */
export function toolSchemas(opts: { readOnly?: boolean } = {}) {
  return listTools()
    .filter((t) => !opts.readOnly || t.readOnly)
    .map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: {
      type: "object",
      ...t.input,
      properties: { event_id: str("The event you are working on"), ...((t.input.properties as object) ?? {}) },
      required: [...(t.needsEvent ? ["event_id"] : []), ...((t.input.required as string[]) ?? [])],
    },
  }));
}

function validateArgs(def: ToolDef, args: Record<string, unknown>) {
  const required = (def.input.required as string[] | undefined) ?? [];
  const missing = required.filter((k) => args[k] === undefined || args[k] === null || args[k] === "");
  if (missing.length) throw new ToolError(`Missing required argument(s): ${missing.join(", ")}`);
  const props = (def.input.properties ?? {}) as Record<string, { type?: string | string[] }>;
  for (const [k, v] of Object.entries(args)) {
    const t = props[k]?.type;
    if (!t || v == null) continue;
    const types = Array.isArray(t) ? t : [t];
    const ok = types.some((ty) =>
      ty === "integer" ? Number.isInteger(v) : ty === "array" ? Array.isArray(v) : ty === "null" ? v === null : typeof v === ty,
    );
    if (!ok) throw new ToolError(`Argument ${k} should be ${types.join(" or ")}`);
  }
}

export type InvokeOptions = { actor: Actor; eventId?: string | null; readOnly?: boolean };

/** Invoke a capability as an actor. Records the operation whether it succeeds or fails. */
export async function callTool(name: string, rawArgs: Record<string, unknown>, opts: InvokeOptions): Promise<unknown> {
  const def = TOOLS.get(name);
  if (!def) throw new ToolError(`Unknown tool ${name}`);
  const { event_id, ...args } = rawArgs ?? {};
  const eventId = (typeof event_id === "string" && event_id) || opts.eventId || null;
  const started = Date.now();
  try {
    if (def.needsEvent && !eventId) throw new ToolError("event_id is required");
    if (opts.readOnly && !isReadOnly(def, args)) throw new ToolError(`This key is read-only; ${name}${def.readOnly ? " with these arguments" : ""} changes data.`);
    validateArgs(def, args);
    const result = await runAs(opts.actor, eventId, () => def.handler(args, { actor: opts.actor, eventId }));
    const summary = def.summarize ? safe(() => def.summarize!(args, result)) : null;
    logOperation(eventId, opts.actor, name, args, summary, true, null, Date.now() - started);
    return result;
  } catch (err) {
    const message = (err as Error).message;
    logOperation(eventId, opts.actor, name, args, null, false, message, Date.now() - started);
    throw err;
  }
}

function safe(fn: () => string): string | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function logOperation(
  eventId: string | null,
  actor: string,
  tool: string,
  input: unknown,
  summary: string | null,
  ok: boolean,
  error: string | null,
  ms: number,
) {
  run(
    "INSERT INTO operations (event_id, actor, tool, input, summary, ok, error, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    eventId,
    actor,
    tool,
    JSON.stringify(input).slice(0, 4000),
    summary,
    ok ? 1 : 0,
    error,
    ms,
    nowIso(),
  );
}

export function customerLabel(toolName: string): string | null {
  return TOOLS.get(toolName)?.customerLabel ?? null;
}

// Shared views

export function productCard(p: Product) {
  const offer = bestOffer(p.id);
  return {
    product_id: p.id,
    name: p.name,
    brand: p.brand,
    variant: p.variant,
    category: p.category,
    specs: Object.fromEntries(Object.entries(p.specs).filter(([k]) => !k.startsWith("raw:"))),
    best_price_cents: offer?.current_price_cents ?? null,
    best_price: money(offer?.current_price_cents),
    list_price_cents: offer?.list_price_cents ?? null,
    image_url: p.image_url,
    best_retailer: offer?.retailer_name ?? null,
    in_stock: offer?.in_stock ?? null,
    sandbox_data: p.is_sandbox,
    forecast: forecastBrief(p.id),
  };
}

function forecastSummary(f: ForecastResult) {
  return {
    status: f.status,
    recommendation: f.recommendation,
    headline: f.headline,
    confidence: f.confidence,
    current_cents: f.stats.current_cents,
    regular_cents: f.stats.reference_cents,
    all_time_low_cents: f.stats.all_time_low_cents,
    p_sale_30d: f.p_sale_30d,
    p_sale_8w: f.p_sale_horizon,
    expected_sale_range_cents: [f.expected_sale_low_cents, f.expected_sale_high_cents],
    target_price_cents: f.target_price_cents,
    p_target_8w: f.p_target_horizon,
    expected_saving_if_wait_cents: f.expected_saving_wait_cents,
    next_windows: f.windows.slice(0, 4).map((w) => ({ start: w.start, end: w.end, p_sale: w.p_sale, events: w.events })),
    evidence: f.evidence,
    limitations: f.limitations,
    simulated_history: f.stats.synthetic,
  };
}

// Event lifecycle

tool<Record<string, never>, unknown>({
  name: "get_event",
  description:
    "Start work on a business event. Returns the event, the business context you need, and the playbook (operating procedure) to follow. Call this first. Pass the event_id from the webhook body.",
  input: { properties: {}, required: [] },
  needsEvent: true,
  customerLabel: "Picked up your request",
  handler: (_a, { eventId, actor }) => {
    const ev = getEvent(eventId!);
    if (!ev) throw new ToolError(`Unknown event ${eventId}`);
    if (ev.status === "completed") return { event: ev, already_done: true, note: "This event is already complete. Do nothing further." };
    markEvent(ev.id, { status: "running", started_at: ev.started_at ?? nowIso(), executor: ev.executor ?? actor });
    return { event: { id: ev.id, type: ev.type, workflow: ev.workflow, created_at: ev.created_at }, context: eventContext(ev.payload), playbook: PLAYBOOKS[ev.type] };
  },
  summarize: (_a, r: any) => `Started ${r.event.type}`,
});

function eventContext(payload: Record<string, unknown>): Record<string, unknown> {
  const ctx: Record<string, unknown> = { ...payload };
  if (typeof payload.request_id === "string") {
    const r = get<Record<string, unknown>>("SELECT id, user_id, kind, input, track, target_price_cents, status FROM requests WHERE id = ?", payload.request_id);
    if (r) {
      if (r.status === "queued") run("UPDATE requests SET status = 'working' WHERE id = ?", r.id as string);
      ctx.request = { ...r, track: r.track === 1 };
      const u = r.user_id ? getUser(r.user_id as string) : null;
      if (u) ctx.user = { user_id: u.id, name: u.name, prefs: u.prefs };
    }
  }
  if (typeof payload.watchlist_id === "string") ctx.watchlist = watchlistView(payload.watchlist_id);
  if (typeof payload.product_id === "string") {
    const p = getProduct(payload.product_id);
    if (p) ctx.product = productCard(p);
  }
  return ctx;
}

tool<{ summary: string }, unknown>({
  name: "complete_event",
  description: "Mark the event's workflow complete. Include a short summary of what you did and why.",
  input: { properties: { summary: str("What was done, decided and why") }, required: ["summary"] },
  needsEvent: true,
  customerLabel: "Finished",
  handler: ({ summary }, { eventId }) => completeEvent(eventId!, summary),
  summarize: (a) => a.summary.slice(0, 300),
});

tool<{ reason: string; retryable?: boolean }, unknown>({
  name: "fail_event",
  description: "Report that the workflow could not be completed. retryable=true schedules another attempt.",
  input: { properties: { reason: str("What went wrong"), retryable: { type: "boolean" } }, required: ["reason"] },
  needsEvent: true,
  handler: ({ reason, retryable }, { eventId }) => failEvent(eventId!, reason, Boolean(retryable)),
  summarize: (a) => `Failed: ${a.reason}`,
});

export function completeEvent(eventId: string, summary: string) {
  const ev = getEvent(eventId);
  if (!ev) throw new ToolError(`Unknown event ${eventId}`);
  markEvent(eventId, { status: "completed", summary, completed_at: nowIso(), error: null });
  const reqId = ev.payload.request_id as string | undefined;
  if (reqId) {
    const r = get<{ status: string; result: string | null }>("SELECT status, result FROM requests WHERE id = ?", reqId);
    if (r && r.status !== "completed" && r.status !== "failed") {
      run(
        "UPDATE requests SET status = 'completed', completed_at = ?, result = COALESCE(result, ?) WHERE id = ?",
        nowIso(),
        JSON.stringify({ headline: summary, product_ids: [] }),
        reqId,
      );
    }
  }
  const wl = ev.payload.watchlist_id as string | undefined;
  if (wl) run("UPDATE watchlists SET status = CASE WHEN status = 'interpreting' THEN 'failed' ELSE status END WHERE id = ?", wl);
  return { ok: true, event_id: eventId, status: "completed" };
}

export function failEvent(eventId: string, reason: string, retryable: boolean) {
  const ev = getEvent(eventId);
  if (!ev) throw new ToolError(`Unknown event ${eventId}`);
  if (retryable && ev.attempts < 4) {
    markEvent(eventId, { status: "pending", error: reason, attempts: ev.attempts + 1, next_attempt_at: backoffIso(ev.attempts + 1) });
    return { ok: true, status: "pending", retry_at: backoffIso(ev.attempts + 1) };
  }
  markEvent(eventId, { status: "failed", error: reason, completed_at: nowIso() });
  const reqId = ev.payload.request_id as string | undefined;
  if (reqId) {
    run(
      "UPDATE requests SET status = 'failed', completed_at = ?, result = COALESCE(result, ?) WHERE id = ? AND status != 'completed'",
      nowIso(),
      JSON.stringify({ headline: reason, product_ids: [] }),
      reqId,
    );
  }
  const wl = ev.payload.watchlist_id as string | undefined;
  if (wl) run("UPDATE watchlists SET status = 'failed' WHERE id = ? AND status = 'interpreting'", wl);
  return { ok: true, status: "failed" };
}

// Catalog

tool<Record<string, never>, unknown>({
  name: "list_categories",
  readOnly: true,
  description: "Product categories and their attribute vocabulary (keys, types, units, options). Use these keys in watchlist specs.",
  input: { properties: {}, required: [] },
  handler: () => ({ categories: CATEGORIES }),
  summarize: () => "Read category schemas",
});

type SearchArgs = {
  query?: string;
  category?: string;
  max_price_cents?: number;
  include_external?: boolean;
  limit?: number;
};

const SEARCH_STOPWORDS = new Set(["a", "an", "the", "of", "and", "or", "for", "to", "with", "in", "on"]);

function searchTokens(query: string): string[] {
  const raw = query.split(/[^a-z0-9.+]+/).filter((t) => t.length > 0);
  const meaningful = raw.filter((t) => !SEARCH_STOPWORDS.has(t));
  return meaningful.length ? meaningful : raw;
}

function searchWords(p: Product): string[] {
  const alias = categoryDef(p.category)?.aliases.join(" ") ?? "";
  const hay = `${p.name} ${p.brand ?? ""} ${p.model ?? ""} ${p.variant ?? ""} ${p.family_key ?? ""} ${alias}`.toLowerCase();
  return [...new Set(hay.split(/[^a-z0-9.+]+/).filter((w) => w.length > 0))];
}

/** Case-folded score in 0..1. 1 is an exact word; partials and typos score lower. */
function tokenScore(token: string, words: string[], flat: string): number {
  if (words.includes(token)) return 1;
  let best = 0;
  const digits = /\d/.test(token);
  for (const word of words) {
    let score = 0;
    if (token.length >= 3 && word.startsWith(token)) score = 0.93;
    else if (word.length >= 4 && token.startsWith(word) && word.length / token.length >= 0.75) score = 0.9;
    else if (digits && token.length >= 3 && word.includes(token)) score = 0.88;
    else if (!digits && token.length >= 4 && word.includes(token) && token.length / word.length >= 0.5) score = 0.86;
    else if (!digits && token.length >= 4) {
      const shared = sharedPrefixLength(token, word);
      const longer = Math.max(token.length, word.length);
      const shorter = Math.min(token.length, word.length);
      // Both strings have to be about the same length, so a short word like "super"
      // does not satisfy a longer query like "superli".
      const similarLength = shorter / longer >= 0.75;
      if (similarLength && shared >= 5 && shared / longer >= 0.65) score = 0.8 + 0.12 * (shared / longer);
      else if (similarLength && token[0] === word[0]) {
        const budget = token.length < 7 ? 1 : token.length < 12 ? 2 : 3;
        if (Math.abs(token.length - word.length) <= budget) {
          const dist = editDistance(token, word, budget);
          if (dist <= budget && dist / longer <= 0.34) score = 0.82 - dist * 0.04;
        }
      }
    }
    if (score > best) best = score;
    if (best >= 0.93) break;
  }
  if (digits && token.length >= 4 && flat.includes(token)) best = Math.max(best, 0.9);
  else if (!digits && token.length >= 6 && flat.includes(token)) best = Math.max(best, 0.85);
  return best;
}

function sharedPrefixLength(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/** Damerau-Levenshtein distance, capped so a poor match stops early. */
function editDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  const prev2 = new Array<number>(lb + 1);
  let prev = new Array<number>(lb + 1);
  let curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, prev2[j - 2] + 1);
      curr[j] = value;
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    prev2.splice(0, prev2.length, ...prev);
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  return prev[lb];
}

export function searchCatalogLocal(args: SearchArgs): Product[] {
  const params: string[] = [];
  let sql = "SELECT * FROM products WHERE 1 = 1";
  if (args.category) {
    sql += " AND category = ?";
    params.push(args.category);
  }
  let rows = all<Parameters<typeof mapProduct>[0]>(sql, ...params).map(mapProduct);
  const q = (args.query ?? "").toLowerCase().trim();
  if (q) {
    const tokens = searchTokens(q);
    const scored = rows
      .map((p, index) => {
        const words = searchWords(p);
        const flat = words.join("");
        const scores = tokens.map((token) => tokenScore(token, words, flat));
        const hits = scores.filter((s) => s >= 0.74).length;
        if (!tokens.length || hits / tokens.length < 0.6) return null;
        const exact = scores.filter((s) => s === 1).length;
        const avg = scores.reduce((sum, s) => sum + s, 0) / scores.length;
        const name = p.name.toLowerCase();
        const phrase = name.includes(q) || name.includes(tokens.join(" ")) ? 1 : 0;
        // Exact token matches outrank prefix, partial, and typo matches.
        const rank = (exact === tokens.length ? 100 : 0) + exact * 10 + phrase * 5 + avg;
        return { p, rank, index };
      })
      .filter((x): x is { p: Product; rank: number; index: number } => x !== null)
      .sort((a, b) => b.rank - a.rank || a.index - b.index);
    rows = scored.map((x) => x.p);
  }
  if (args.max_price_cents != null) {
    rows = rows.filter((p) => {
      const o = bestOffer(p.id);
      return o?.current_price_cents != null && o.current_price_cents <= args.max_price_cents!;
    });
  }
  return rows.slice(0, args.limit ?? 25);
}

tool<SearchArgs, unknown>({
  name: "search_catalog",
  readOnly: (a: { include_external?: boolean }) => !a.include_external,
  description:
    "Search DealWatch's product catalog by text and/or category. Text matching is case-insensitive and tolerates partial words and misspellings; exact matches rank first. include_external=true also queries enabled external providers (e.g. Best Buy) and imports matches into the catalog.",
  input: {
    properties: {
      query: str("Free text: brand, model, name"),
      category: str("Category key"),
      max_price_cents: int("Only products currently at or below this price"),
      include_external: { type: "boolean" },
      limit: int("Max results (default 25)"),
    },
    required: [],
  },
  customerLabel: "Searched the catalog",
  handler: async (args) => {
    if (args.include_external && args.query) await searchProviders(args.query, { category: args.category, limit: 8 });
    return { results: searchCatalogLocal(args).map(productCard) };
  },
  summarize: (a, r: any) => `Searched "${a.query ?? a.category ?? ""}": ${r.results.length} result(s)`,
});

tool<{ url: string }, unknown>({
  name: "resolve_product_url",
  description: "Identify the product at a retailer URL, add it to the catalog if new, and record its current price.",
  input: { properties: { url: str("Retailer product URL") }, required: ["url"] },
  customerLabel: "Identified the product",
  handler: async ({ url }) => {
    try {
      const r = await resolveUrl(url);
      return { product: productCard(r.product), created: r.createdProduct, via: r.provider, listings: r.listings.map((l) => ({ listing_id: l.id, retailer: l.retailer_name, condition: l.condition })) };
    } catch (err) {
      throw new ToolError((err as Error).message);
    }
  },
  summarize: (_a, r: any) => `${r.created ? "Added" : "Found"} ${r.product.name} (${r.via})`,
});

tool<{ product_id: string }, unknown>({
  name: "get_product",
  readOnly: true,
  description: "Full product record: specs (including raw retailer attributes), offers per retailer/condition, price-history statistics and latest forecast.",
  input: { properties: { product_id: str("Product id") }, required: ["product_id"] },
  handler: ({ product_id }) => {
    const p = getProduct(product_id);
    if (!p) throw new ToolError(`Unknown product ${product_id}`);
    const { series, obsCount } = dailySeries(product_id);
    const stats = historyStats(series, obsCount);
    const fc = latestForecast(product_id);
    return {
      product: { ...p },
      offers: listingsForProduct(product_id).map((l) => ({
        listing_id: l.id,
        retailer: l.retailer_name,
        condition: l.condition,
        price_cents: l.current_price_cents,
        in_stock: l.in_stock,
        url: l.url,
        last_checked_at: l.last_checked_at,
      })),
      history: { ...stats, episodes: stats.episodes.slice(-8) },
      latest_forecast: fc ? forecastSummary(fc.forecast) : null,
    };
  },
  summarize: (a) => `Reviewed product ${a.product_id}`,
});

tool<{ product_id: string; category?: string; specs: Record<string, SpecValue>; note?: string }, unknown>({
  name: "update_product_specs",
  description:
    "Set normalized spec attributes on a product (catalog management). Only use values stated by the retailer/manufacturer. Keys must exist in the category schema.",
  input: {
    properties: {
      product_id: str("Product id"),
      category: str("Optional: set/correct the category key"),
      specs: { type: "object", description: "attribute key -> value" },
      note: str("Where the values came from"),
    },
    required: ["product_id", "specs"],
  },
  customerLabel: "Organized product specifications",
  handler: ({ product_id, category, specs }) => {
    const p = getProduct(product_id);
    if (!p) throw new ToolError(`Unknown product ${product_id}`);
    const cat = category ?? p.category;
    if (!categoryDef(cat)) throw new ToolError(`Unknown category ${cat}`);
    const bad = Object.keys(specs).filter((k) => !attrDef(cat, k));
    if (bad.length) throw new ToolError(`Unknown attribute(s) for ${cat}: ${bad.join(", ")}`);
    run("UPDATE products SET category = ?, specs = ?, updated_at = ? WHERE id = ?", cat, JSON.stringify({ ...p.specs, ...specs }), nowIso(), product_id);
    return { product: productCard(getProduct(product_id)!) };
  },
  summarize: (a) => `Updated specs (${Object.keys(a.specs).join(", ")})`,
});

tool<{ product_id: string }, unknown>({
  name: "refresh_prices",
  description: "Check every offer for a product with its data provider now and record the observations.",
  input: { properties: { product_id: str("Product id") }, required: ["product_id"] },
  customerLabel: "Checked current prices",
  handler: async ({ product_id }) => {
    const out = [];
    for (const l of listingsForProduct(product_id)) {
      const provider = providerFor(l);
      if (!provider?.enabled()) continue;
      try {
        const r = await provider.poll(l);
        if (r) {
          const c = recordObservation(l.id, r.price_cents, r.in_stock, provider.key, { synthetic: provider.key === "sandbox" });
          out.push({ retailer: l.retailer_name, condition: l.condition, price_cents: r.price_cents, in_stock: r.in_stock, changed: c.price_changed });
        }
        setIntegrationStatus(provider.key, true, "poll ok");
      } catch (err) {
        setIntegrationStatus(provider.key, false, `poll failed: ${(err as Error).message}`);
        out.push({ retailer: l.retailer_name, error: (err as Error).message });
      }
    }
    return { offers: out };
  },
  summarize: (_a, r: any) => `Checked ${r.offers.length} offer(s)`,
});

// Forecasting

tool<{ product_id: string; target_price_cents?: number }, unknown>({
  name: "run_forecast",
  description:
    "Run the statistical price forecast for a product (deterministic model over stored history) and store it. Returns sale probabilities, expected sale prices, target-price likelihood, recommendation and evidence.",
  input: {
    properties: { product_id: str("Product id"), target_price_cents: int("Optional customer target price") },
    required: ["product_id"],
  },
  customerLabel: "Forecast future prices",
  handler: ({ product_id, target_price_cents }) => {
    const { id: fid, forecast, previous } = generateForecast(product_id, { targetCents: target_price_cents ?? null });
    const shift =
      previous?.p_sale_30d != null && forecast.p_sale_30d != null ? Math.round((forecast.p_sale_30d - previous.p_sale_30d) * 100) / 100 : null;
    return {
      forecast_id: fid,
      ...forecastSummary(forecast),
      change_vs_previous: previous ? { previous_recommendation: previous.recommendation, p_sale_30d_shift: shift } : null,
    };
  },
  summarize: (_a, r: any) =>
    r.status === "ok" ? `Forecast: ${r.recommendation}, ${Math.round((r.p_sale_30d ?? 0) * 100)}% sale chance in 30d` : "Forecast: insufficient history",
});

// Customer requests and watches

tool<{ request_id: string; product_ids: string[]; headline: string; details?: string; recommendation?: string }, unknown>({
  name: "record_request_result",
  description: "Publish the result of a customer's request to the customer app (what was found and the advice).",
  input: {
    properties: {
      request_id: str("Request id from context"),
      product_ids: { type: "array", items: { type: "string" } },
      headline: str("One sentence answer for the customer"),
      details: str("Optional: 1-4 short sentences of explanation"),
      recommendation: str("Optional: buy_now | wait | fair_price | no_forecast"),
    },
    required: ["request_id", "product_ids", "headline"],
  },
  customerLabel: "Prepared your results",
  handler: ({ request_id, product_ids, headline, details, recommendation }) => {
    const r = get<{ id: string }>("SELECT id FROM requests WHERE id = ?", request_id);
    if (!r) throw new ToolError(`Unknown request ${request_id}`);
    const unknown = product_ids.filter((p) => !getProduct(p));
    if (unknown.length) throw new ToolError(`Unknown product id(s): ${unknown.join(", ")}`);
    run(
      "UPDATE requests SET status = 'completed', completed_at = ?, result = ? WHERE id = ?",
      nowIso(),
      JSON.stringify({ product_ids, headline, details: details ?? null, recommendation: recommendation ?? null }),
      request_id,
    );
    return { ok: true };
  },
  summarize: (a) => `Published result: ${a.headline}`,
});

tool<{ user_id: string; product_id: string; target_price_cents?: number }, unknown>({
  name: "create_watch",
  description: "Start tracking a specific product for a customer, optionally with a target price.",
  input: {
    properties: { user_id: str("Customer id"), product_id: str("Product id"), target_price_cents: int("Target price") },
    required: ["user_id", "product_id"],
  },
  customerLabel: "Started tracking",
  handler: ({ user_id, product_id, target_price_cents }) => {
    if (!getUser(user_id)) throw new ToolError(`Unknown user ${user_id}`);
    if (!getProduct(product_id)) throw new ToolError(`Unknown product ${product_id}`);
    return { watch_id: upsertWatch(user_id, product_id, target_price_cents ?? null) };
  },
  summarize: (a) => `Watching for customer${a.target_price_cents ? ` (target ${money(a.target_price_cents)})` : ""}`,
});

export function upsertWatch(userId: string, productId: string, target: number | null): string {
  const now = nowIso();
  const existing = get<{ id: string }>("SELECT id FROM watches WHERE user_id = ? AND product_id = ?", userId, productId);
  if (existing) {
    run("UPDATE watches SET target_price_cents = ?, active = 1, updated_at = ? WHERE id = ?", target, now, existing.id);
    return existing.id;
  }
  const wid = id("wch");
  run(
    "INSERT INTO watches (id, user_id, product_id, target_price_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    wid,
    userId,
    productId,
    target,
    now,
    now,
  );
  return wid;
}

// Dynamic watchlists

export function watchlistView(watchlistId: string) {
  const w = get<Record<string, unknown>>("SELECT * FROM watchlists WHERE id = ?", watchlistId);
  if (!w) return null;
  const candidates = all<Record<string, unknown>>(
    "SELECT product_id, status, fit_score, rationale FROM watchlist_candidates WHERE watchlist_id = ? AND status IN ('match','over_budget') ORDER BY status, fit_score DESC",
    watchlistId,
  );
  return {
    watchlist_id: w.id,
    user_id: w.user_id,
    title: w.title,
    prompt: w.prompt,
    status: w.status,
    spec: w.spec ? JSON.parse(w.spec as string) : null,
    candidates: candidates.map((c) => ({ ...c, name: getProduct(c.product_id as string)?.name, price_cents: bestOffer(c.product_id as string)?.current_price_cents ?? null })),
  };
}

tool<{ watchlist_id: string; spec: WatchlistSpec; title?: string }, unknown>({
  name: "save_watchlist_spec",
  description:
    "Save your structured interpretation of a dynamic watchlist (category, hard requirements, preferences, budget, stretch). Validated against the category schema; fix any problems returned.",
  input: {
    properties: { watchlist_id: str("Watchlist id"), spec: specSchema, title: str("Short title, e.g. 'Lightweight wireless gaming mouse'") },
    required: ["watchlist_id", "spec"],
  },
  customerLabel: "Understood what you're looking for",
  handler: ({ watchlist_id, spec, title }) => {
    const w = get<{ id: string }>("SELECT id FROM watchlists WHERE id = ?", watchlist_id);
    if (!w) throw new ToolError(`Unknown watchlist ${watchlist_id}`);
    const normalized: WatchlistSpec = { ...spec, must: spec.must ?? [], prefer: spec.prefer ?? [], stretch_pct: spec.stretch_pct ?? 0.35 };
    const problems = validateSpec(normalized);
    if (problems.length) throw new ToolError(`Spec invalid: ${problems.join("; ")}`);
    run(
      "UPDATE watchlists SET spec = ?, title = COALESCE(?, title), status = 'active', updated_at = ? WHERE id = ?",
      JSON.stringify(normalized),
      title ?? null,
      nowIso(),
      watchlist_id,
    );
    return { ok: true, spec: normalized };
  },
  summarize: (a) => `Interpreted watchlist: ${a.spec.summary}`,
});

function loadSpec(watchlistId: string): WatchlistSpec {
  const w = get<{ spec: string | null }>("SELECT spec FROM watchlists WHERE id = ?", watchlistId);
  if (!w) throw new ToolError(`Unknown watchlist ${watchlistId}`);
  if (!w.spec) throw new ToolError("Watchlist has no spec yet. Call save_watchlist_spec first.");
  return JSON.parse(w.spec);
}

tool<{ watchlist_id: string; product_ids?: string[] }, unknown>({
  name: "evaluate_candidates",
  readOnly: true,
  description:
    "Deterministically check products against a watchlist spec (hard requirements, preferences, budget). Without product_ids, evaluates every catalog product in the spec's category. Does not write anything.",
  input: {
    properties: { watchlist_id: str("Watchlist id"), product_ids: { type: "array", items: { type: "string" } } },
    required: ["watchlist_id"],
  },
  customerLabel: "Compared products against your requirements",
  handler: ({ watchlist_id, product_ids }) => {
    const spec = loadSpec(watchlist_id);
    const products = product_ids?.length
      ? product_ids.map((p) => getProduct(p)).filter((p): p is Product => Boolean(p))
      : searchCatalogLocal({ category: spec.category, limit: 5000 });
    const family = new Map(products.map((p) => [p.id, p.family_key]));
    const current = new Map(
      all<{ product_id: string; status: string }>("SELECT product_id, status FROM watchlist_candidates WHERE watchlist_id = ?", watchlist_id).map((r) => [
        r.product_id,
        r.status,
      ]),
    );
    const evaluations = products
      .map((p) => ({ name: p.name, current_status: current.get(p.id) ?? null, ...evaluateProduct(p, spec) }))
      .sort((a, b) => order(a.status) - order(b.status) || b.fit_score - a.fit_score || (a.price_cents ?? Infinity) - (b.price_cents ?? Infinity));
    return {
      counts: { match: evaluations.filter((e) => e.status === "match").length, over_budget: evaluations.filter((e) => e.status === "over_budget").length, rejected: evaluations.filter((e) => e.status === "rejected").length },
      evaluations: evaluations.map((e) => ({
        product_id: e.product_id,
        family_key: family.get(e.product_id) ?? null,
        name: e.name,
        fit: fitFacts(spec.category, e.checks),
        status: e.status,
        current_status: e.current_status,
        fit_score: e.fit_score,
        price_cents: e.price_cents,
        failed: e.failed,
      })),
    };
  },
  summarize: (_a, r: any) => `Evaluated: ${r.counts.match} match, ${r.counts.over_budget} over budget, ${r.counts.rejected} rejected`,
});

const order = (s: string) => ({ match: 0, over_budget: 1, rejected: 2, dismissed: 3 })[s] ?? 9;

/** The product's own values for the requirements it meets, e.g. "Weight 54 g, wireless". */
function fitFacts(category: string, checks: { attr: string; kind: string; pass: boolean | null; actual: unknown }[]): string {
  const parts: string[] = [];
  for (const c of checks) {
    if (c.kind !== "must" || c.pass !== true || c.actual == null || c.attr === "name") continue;
    const a = attrDef(category, c.attr);
    const label = a?.label ?? c.attr.replace(/_/g, " ");
    if (typeof c.actual === "boolean") parts.push(label.toLowerCase());
    else parts.push(`${label} ${Array.isArray(c.actual) ? c.actual.join(", ") : String(c.actual)}${a?.unit ? ` ${a.unit}` : ""}`);
  }
  const text = parts.join(", ");
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

type CandidateInput = { product_id: string; status: Exclude<CandidateStatus, "dismissed">; rationale: string };

tool<{ watchlist_id: string; candidates: CandidateInput[] }, unknown>({
  name: "update_watchlist_candidates",
  description:
    "Add or update products in a dynamic watchlist with your rationale. status: match | over_budget | rejected. A product can't be marked match/over_budget if it fails a hard requirement; the response lists anything not applied. Customer-dismissed products are left alone.",
  input: {
    properties: {
      watchlist_id: str("Watchlist id"),
      candidates: {
        type: "array",
        items: {
          type: "object",
          properties: { product_id: str("Product id"), status: { type: "string", enum: ["match", "over_budget", "rejected"] }, rationale: str("One sentence") },
          required: ["product_id", "status", "rationale"],
        },
      },
    },
    required: ["watchlist_id", "candidates"],
  },
  customerLabel: "Built your watchlist",
  handler: ({ watchlist_id, candidates }) => {
    const spec = loadSpec(watchlist_id);
    const applied: { product_id: string; status: string; previous: string | null }[] = [];
    const notApplied: { product_id: string; reason: string }[] = [];
    tx(() => {
      for (const c of candidates) {
        const p = getProduct(c.product_id);
        if (!p) {
          notApplied.push({ product_id: c.product_id, reason: "unknown product" });
          continue;
        }
        const ev = evaluateProduct(p, spec);
        const prev = get<{ status: string }>("SELECT status FROM watchlist_candidates WHERE watchlist_id = ? AND product_id = ?", watchlist_id, p.id);
        if (prev?.status === "dismissed") {
          notApplied.push({ product_id: p.id, reason: "customer dismissed this product" });
          continue;
        }
        if (c.status !== "rejected" && ev.status === "rejected") {
          notApplied.push({ product_id: p.id, reason: `fails requirements: ${ev.failed.join("; ")}` });
          continue;
        }
        // Budget status is factual; keep the deterministic one when the Bot accepts the product.
        const status = c.status === "rejected" ? "rejected" : ev.status;
        const now = nowIso();
        run(
          `INSERT INTO watchlist_candidates (watchlist_id, product_id, status, fit_score, rationale, checks, added_by, added_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(watchlist_id, product_id) DO UPDATE SET status = excluded.status, fit_score = excluded.fit_score,
             rationale = excluded.rationale, checks = excluded.checks, updated_at = excluded.updated_at`,
          watchlist_id,
          p.id,
          status,
          ev.fit_score,
          c.rationale,
          JSON.stringify(ev.checks),
          currentActor(),
          now,
          now,
        );
        applied.push({ product_id: p.id, status, previous: prev?.status ?? null });
      }
      run("UPDATE watchlists SET last_evaluated_at = ?, updated_at = ? WHERE id = ?", nowIso(), nowIso(), watchlist_id);
    });
    return { applied, not_applied: notApplied };
  },
  summarize: (_a, r: any) =>
    `Watchlist updated: ${r.applied.filter((x: any) => x.status !== "rejected").length} tracked, ${r.applied.filter((x: any) => x.status === "rejected").length} rejected` +
    (r.not_applied.length ? `, ${r.not_applied.length} refused` : ""),
});


// Market opportunity analysis

tool<{ product_id: string; previous_price_cents?: number }, unknown>({
  name: "find_affected",
  readOnly: true,
  description:
    "Who could care about this product right now: active watches (with target checks) and active dynamic watchlists in its category (with a fresh evaluation). Also returns deterministic opportunity facts (drop size, historical low, forecast).",
  input: { properties: { product_id: str("Product id"), previous_price_cents: int("Price before the change, if known") }, required: ["product_id"] },
  handler: ({ product_id, previous_price_cents }) => {
    const p = getProduct(product_id);
    if (!p) throw new ToolError(`Unknown product ${product_id}`);
    const offer = bestOffer(product_id);
    const price = offer?.current_price_cents ?? null;
    const { series, obsCount } = dailySeries(product_id);
    const prior = series.slice(0, -1);
    const priorLow = prior.length ? Math.min(...prior.map((s) => s.price)) : null;
    const stats = historyStats(series, obsCount);
    const fc = forecastBrief(product_id);
    const opportunity = {
      product: productCard(p),
      price_cents: price,
      retailer: offer?.retailer_name ?? null,
      previous_price_cents: previous_price_cents ?? null,
      drop_pct: previous_price_cents && price ? Math.round((1 - price / previous_price_cents) * 1000) / 1000 : null,
      regular_cents: stats.reference_cents,
      below_regular_pct: stats.reference_cents && price ? Math.round((1 - price / stats.reference_cents) * 1000) / 1000 : null,
      previous_low_cents: priorLow,
      is_new_low: priorLow != null && price != null && price < priorLow,
      forecast: fc,
    };
    const watches = all<{ id: string; user_id: string; target_price_cents: number | null; notify_any_drop: number }>(
      "SELECT id, user_id, target_price_cents, notify_any_drop FROM watches WHERE product_id = ? AND active = 1",
      product_id,
    ).map((w) => {
      const u = getUser(w.user_id)!;
      return {
        watch_id: w.id,
        user_id: w.user_id,
        customer_name: u.name,
        prefs: u.prefs,
        target_price_cents: w.target_price_cents,
        target_reached: w.target_price_cents != null && price != null && price <= w.target_price_cents,
        notify_any_drop: w.notify_any_drop === 1,
        last_notified: lastNotified(w.user_id, product_id),
      };
    });
    const watchlists = all<{ id: string; user_id: string; title: string; spec: string; notify: string }>(
      "SELECT id, user_id, title, spec, notify FROM watchlists WHERE status = 'active' AND spec IS NOT NULL",
    )
      .filter((w) => JSON.parse(w.spec).category === p.category)
      .map((w) => {
        const spec = JSON.parse(w.spec) as WatchlistSpec;
        const ev = evaluateProduct(p, spec);
        const cur = get<{ status: string }>("SELECT status FROM watchlist_candidates WHERE watchlist_id = ? AND product_id = ?", w.id, product_id);
        const best = get<{ product_id: string; fit_score: number }>(
          "SELECT product_id, fit_score FROM watchlist_candidates WHERE watchlist_id = ? AND status = 'match' AND product_id != ? ORDER BY fit_score DESC LIMIT 1",
          w.id,
          product_id,
        );
        return {
          watchlist_id: w.id,
          user_id: w.user_id,
          title: w.title,
          spec_summary: spec.summary,
          budget_cents: spec.budget_cents,
          notify: JSON.parse(w.notify),
          current_candidate_status: cur?.status ?? null,
          evaluation: { status: ev.status, fit_score: ev.fit_score, failed: ev.failed },
          best_other_match: best ? { product_id: best.product_id, fit_score: best.fit_score, price_cents: bestOffer(best.product_id)?.current_price_cents ?? null } : null,
        };
      })
      .filter((w) => w.current_candidate_status !== "dismissed" && (w.current_candidate_status || w.evaluation.status !== "rejected"));
    return { opportunity, watches, watchlists };
  },
  summarize: (_a, r: any) => `Affected: ${r.watches.length} watch(es), ${r.watchlists.length} watchlist(s)`,
});

function lastNotified(userId: string, productId: string) {
  return get<{ kind: string; created_at: string }>(
    "SELECT kind, created_at FROM notifications WHERE user_id = ? AND product_id = ? ORDER BY created_at DESC LIMIT 1",
    userId,
    productId,
  ) ?? null;
}

// Notifications

type NotifyArgs = {
  user_id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  product_id?: string;
  watchlist_id?: string;
  price_cents?: number;
};

tool<NotifyArgs, unknown>({
  name: "send_notification",
  description:
    "Deliver a notification to a customer (in-app). Enforces the customer's preferences, daily cap and de-duplication; returns sent=false with the reason when suppressed.",
  input: {
    properties: {
      user_id: str("Customer id"),
      kind: { type: "string", enum: ["target_reached", "price_drop", "historical_low", "new_match", "better_alternative", "back_in_stock", "sale_predicted"] },
      title: str("Short title"),
      body: str("1-3 sentences explaining why this is worth their attention"),
      product_id: str("Product id"),
      watchlist_id: str("Watchlist id"),
      price_cents: int("Price this notification is about"),
    },
    required: ["user_id", "kind", "title", "body"],
  },
  handler: (a) => sendNotification(a),
  summarize: (a, r: any) => (r.sent ? `Notified customer: ${a.title}` : `Notification suppressed (${r.reason})`),
});

export function sendNotification(a: NotifyArgs): { sent: boolean; reason?: string; notification_id?: string } {
  const u = getUser(a.user_id);
  if (!u) throw new ToolError(`Unknown user ${a.user_id}`);
  if (!u.prefs.inApp) return { sent: false, reason: "customer turned notifications off" };
  if (a.kind === "sale_predicted" && !u.prefs.predictions) return { sent: false, reason: "customer opted out of prediction alerts" };
  if (a.watchlist_id) {
    const w = get<{ notify: string; user_id: string }>("SELECT notify, user_id FROM watchlists WHERE id = ?", a.watchlist_id);
    if (!w || w.user_id !== a.user_id) throw new ToolError("Watchlist does not belong to that customer");
    const n = JSON.parse(w.notify);
    if ((a.kind === "new_match" || a.kind === "better_alternative") && n.newMatches === false) return { sent: false, reason: "watchlist new-match alerts off" };
    if ((a.kind === "price_drop" || a.kind === "historical_low") && n.priceDrops === false) return { sent: false, reason: "watchlist price-drop alerts off" };
    if (a.kind === "target_reached" && n.targetReached === false) return { sent: false, reason: "watchlist within-budget alerts off" };
  }
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const today = get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND created_at >= ?", a.user_id, since)!.n;
  if (today >= u.prefs.dailyCap) return { sent: false, reason: `daily cap of ${u.prefs.dailyCap} reached` };
  const subject = a.product_id ?? a.watchlist_id ?? "general";
  if (a.product_id) {
    const recent = get<{ dedupe_key: string }>(
      `SELECT dedupe_key FROM notifications WHERE user_id = ? AND product_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1`,
      a.user_id,
      a.product_id,
      new Date(Date.now() - 3 * 86_400_000).toISOString(),
    );
    const lastPart = recent?.dedupe_key.split(":").pop();
    const lastPrice = lastPart ? Number(lastPart) : NaN;
    if (recent && a.price_cents != null && Number.isFinite(lastPrice) && a.price_cents >= lastPrice) {
      return { sent: false, reason: "already notified about this product at this price or lower in the last 3 days" };
    }
  }
  const dedupe = `${a.user_id}:${a.kind}:${subject}:${a.price_cents ?? ""}`;
  if (get("SELECT 1 FROM notifications WHERE dedupe_key = ?", dedupe)) return { sent: false, reason: "duplicate" };
  const nid = id("ntf");
  run(
    `INSERT INTO notifications (id, user_id, kind, title, body, product_id, watchlist_id, event_id, dedupe_key, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    nid,
    a.user_id,
    a.kind,
    a.title.slice(0, 140),
    a.body.slice(0, 600),
    a.product_id ?? null,
    a.watchlist_id ?? null,
    currentEventId(),
    dedupe,
    currentActor(),
    nowIso(),
  );
  return { sent: true, notification_id: nid };
}

