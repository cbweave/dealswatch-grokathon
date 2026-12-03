/**
 * DealWatch customer backend. Instant answers (search, product pages, history, forecasts) are
 * served directly from the database. Work that needs Grok Bot (identifying a pasted product,
 * finding something not in the catalog, building a dynamic watchlist) is recorded as a request
 * and handed to operations as a signed `request.submitted` webhook.
 */
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { cors } from "hono/cors";
import {
  loadEnv,
  db,
  all,
  get,
  run,
  id,
  nowIso,
  hashPassword,
  verifyPassword,
  createSession,
  deleteSession,
  sessionSubject,
  emitEvent,
  getUser,
  getProduct,
  listingsForProduct,
  productCard,
  searchCatalogLocal,
  latestForecast,
  generateForecast,
  computeForecast,
  dailySeries,
  historyStats,
  evaluateProduct,
  upsertWatch,
  watchlistView,
  customerLabel,
  categoryDef,
  validateSpec,
  runAs,
  DEFAULT_PREFS,
  mapProduct,
  referencePrices,
  bestOffer,
  type UserPrefs,
  type WatchlistSpec,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  ApiKeyError,
  MAX_API_KEYS_PER_USER,
  type ApiKeyScope,
} from "@dealwatch/core";
import { agentCaller, agentToolSchemas, AgentError, callAgentTool, handleAgentMcp, type AgentCaller } from "./agent.ts";

loadEnv();
db();

const app = new Hono();
const ORIGIN = process.env.CUSTOMER_ORIGIN || "http://localhost:5173";
app.use("/api/*", cors({ origin: ORIGIN, credentials: true }));

const COOKIE = "dw_session";
/** Set only for in-process calls made by a customer's agent (see agent.ts); network requests can't set it. */
function agentOf(c: Context): AgentCaller | null {
  return (c.env as { agent?: AgentCaller } | undefined)?.agent ?? null;
}
function userId(c: Context): string | null {
  const agent = agentOf(c);
  if (agent) return agent.uid;
  return sessionSubject("customer", getCookie(c, COOKIE));
}
/** Account-level actions (keys) need the signed-in browser session, never an agent key. */
function requireBrowserUser(c: Context): string {
  if (agentOf(c)) throw new HttpError(403, "Agent keys can't manage keys.");
  return requireUser(c);
}
function requireUser(c: Context): string {
  const u = userId(c);
  if (!u) throw new HttpError(401, "Sign in to do that.");
  return u;
}
class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: "Something went wrong." }, 500);
});

async function body<T>(c: Context): Promise<T> {
  return (await c.req.json().catch(() => ({}))) as T;
}

// Auth

/**
 * What a guest asked for before creating an account or signing in. It runs as soon as the
 * account exists, so the watchlist (or price tracking) and its alerts start right away.
 */
type FollowUp = { request?: RequestInput; watch?: { product_id?: string; target_price_cents?: number | null } };

async function runFollowUp(uid: string, then: FollowUp | undefined) {
  if (!then) return {};
  try {
    if (then.request) return await submitRequest(uid, then.request);
    if (then.watch?.product_id && getProduct(then.watch.product_id))
      return { watch_id: upsertWatch(uid, then.watch.product_id, validTarget(then.watch.target_price_cents)), product_id: then.watch.product_id };
  } catch (err) {
    return { follow_up_error: err instanceof HttpError ? err.message : "Your account is ready, but that didn't go through. Try again." };
  }
  return {};
}

app.post("/api/auth/signup", async (c) => {
  const { email, password, name, then } = await body<{ email?: string; password?: string; name?: string; then?: FollowUp }>(c);
  const e = (email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new HttpError(400, "Enter a valid email address.");
  if (!password || password.length < 8) throw new HttpError(400, "Use a password of at least 8 characters.");
  if (get("SELECT 1 FROM users WHERE email = ?", e)) throw new HttpError(409, "An account with that email already exists.");
  const uid = id("usr");
  run(
    "INSERT INTO users (id, email, name, password_hash, prefs, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    uid,
    e,
    (name ?? "").trim() || e.split("@")[0],
    hashPassword(password),
    JSON.stringify(DEFAULT_PREFS),
    nowIso(),
  );
  setCookie(c, COOKIE, createSession("customer", uid), { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 30 * 86400 });
  return c.json({ user: getUser(uid), ...(await runFollowUp(uid, then)) });
});

app.post("/api/auth/login", async (c) => {
  const { email, password, then } = await body<{ email?: string; password?: string; then?: FollowUp }>(c);
  const r = get<{ id: string; password_hash: string }>("SELECT id, password_hash FROM users WHERE email = ?", (email ?? "").trim().toLowerCase());
  if (!r || !password || !verifyPassword(password, r.password_hash)) throw new HttpError(401, "Wrong email or password.");
  setCookie(c, COOKIE, createSession("customer", r.id), { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 30 * 86400 });
  return c.json({ user: getUser(r.id), ...(await runFollowUp(r.id, then)) });
});

app.post("/api/auth/logout", (c) => {
  deleteSession(getCookie(c, COOKIE));
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ ok: true });
});

app.get("/api/me", (c) => {
  const uid = userId(c);
  if (!uid) return c.json({ user: null });
  const unread = get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", uid)!.n;
  return c.json({ user: getUser(uid), unread });
});

app.put("/api/me/prefs", async (c) => {
  const uid = requireUser(c);
  const patch = await body<Partial<UserPrefs> & { name?: string }>(c);
  const u = getUser(uid)!;
  const prefs: UserPrefs = {
    inApp: patch.inApp ?? u.prefs.inApp,
    predictions: patch.predictions ?? u.prefs.predictions,
    minDropPct: clampNum(patch.minDropPct ?? u.prefs.minDropPct, 0.01, 0.5),
    dailyCap: Math.round(clampNum(patch.dailyCap ?? u.prefs.dailyCap, 1, 50)),
  };
  run("UPDATE users SET prefs = ?, name = COALESCE(?, name) WHERE id = ?", JSON.stringify(prefs), patch.name?.trim() || null, uid);
  return c.json({ user: getUser(uid) });
});

function clampNum(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo;
}

// Instant intelligence

function page(c: Context): { offset: number; limit: number } {
  const offset = Math.max(0, Number(c.req.query("offset")) || 0);
  const limit = Math.min(48, Math.max(1, Number(c.req.query("limit")) || 24));
  return { offset, limit };
}

app.get("/api/search", (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const category = c.req.query("category") || undefined;
  const everything = c.req.query("all") === "1";
  if (!q && !category && !everything) return c.json({ results: [], total: 0, has_more: false });
  const { offset, limit } = page(c);
  let all = searchCatalogLocal({ query: q, category, limit: 5000 });
  if (!q) {
    // Accessories and uncategorized items are reachable by search or link, not by browsing.
    if (!category) all = all.filter((p) => p.category !== "other");
    // Browsing (a category or everything): in-stock first, brands alternated so one big catalog doesn't fill the page.
    const withOffer = all.map((p) => ({ p, o: bestOffer(p.id), best_retailer: null as string | null }));
    for (const x of withOffer) x.best_retailer = x.o?.retailer_name ?? null;
    const inStock = interleave(withOffer.filter((x) => x.o?.in_stock !== false));
    const out = withOffer.filter((x) => x.o?.in_stock === false);
    all = [...inStock, ...out].map((x) => x.p);
  }
  // Cards (prices, forecasts) are only built for the requested page.
  return c.json({ results: all.slice(offset, offset + limit).map(productCard), total: all.length, has_more: offset + limit < all.length });
});

let dealsCache: { key: string; data: { real: any[]; sandbox: any[] } } | null = null;
app.get("/api/deals", (c) => {
  // Recompute only when prices or the catalog changed.
  const { key } = get<{ key: string }>("SELECT COUNT(*) || ':' || COALESCE(MAX(last_changed_at), '') AS key FROM listings")!;
  if (dealsCache?.key !== key) {
    const items = all<Parameters<typeof mapProduct>[0]>("SELECT * FROM products WHERE category != 'other'")
      .map(mapProduct)
      .map((p) => {
        const card = productCard(p);
        const { series, obsCount } = dailySeries(p.id);
        const stats = historyStats(series, obsCount);
        // Discount vs DealWatch's own price history when it has 3+ weeks, else vs the retailer's list price.
        const history = stats.days_covered >= 21 && stats.reference_cents != null;
        const regular = history ? stats.reference_cents : card.list_price_cents;
        const off = regular && card.best_price_cents != null ? 1 - card.best_price_cents / regular : 0;
        return {
          ...card,
          regular_cents: regular,
          basis: history ? "history" : "retailer",
          off_pct: Math.round(off * 1000) / 1000,
          at_low: history && card.best_price_cents != null && card.best_price_cents <= stats.all_time_low_cents!,
        };
      })
      .filter((d) => d.off_pct >= 0.05 && d.in_stock !== false)
      .sort((a, b) => b.off_pct - a.off_pct);
    dealsCache = { key, data: { real: interleave(items.filter((d) => !d.sandbox_data)), sandbox: items.filter((d) => d.sandbox_data) } };
  }
  const { offset, limit } = page(c);
  const { real, sandbox } = dealsCache.data;
  return c.json({ items: real.slice(offset, offset + limit), has_more: offset + limit < real.length, sandbox: offset === 0 ? sandbox.slice(0, 12) : [] });
});

/** Alternate retailers (each in discount order) so one big catalog doesn't crowd out the rest. */
function interleave<T extends { best_retailer: string | null }>(sorted: T[]): T[] {
  const queues = new Map<string, T[]>();
  for (const d of sorted) queues.set(d.best_retailer ?? "", [...(queues.get(d.best_retailer ?? "") ?? []), d]);
  const out: T[] = [];
  while (out.length < sorted.length) for (const q of queues.values()) if (q.length) out.push(q.shift()!);
  return out;
}

app.get("/api/categories", (c) =>
  c.json({
    items: all<{ category: string; n: number }>("SELECT category, COUNT(*) AS n FROM products WHERE category != 'other' GROUP BY category ORDER BY n DESC").map((r) => ({
      key: r.category,
      label: categoryDef(r.category)?.label ?? r.category,
      count: r.n,
    })),
  }),
);

app.get("/api/stats", (c) =>
  c.json(
    get(
      `SELECT (SELECT COUNT(*) FROM products WHERE category != 'other' AND is_sandbox = 0) AS products,
              (SELECT COUNT(DISTINCT l.retailer_id) FROM listings l JOIN retailers r ON r.id = l.retailer_id WHERE l.active = 1 AND r.is_sandbox = 0) AS stores,
              (SELECT MAX(last_checked_at) FROM listings WHERE active = 1) AS last_checked_at`,
    ),
  ),
);

app.get("/api/products/:id", (c) => {
  const p = getProduct(c.req.param("id"));
  if (!p) throw new HttpError(404, "Product not found.");
  const uid = userId(c);
  const watch = uid ? get<{ id: string; target_price_cents: number | null }>("SELECT id, target_price_cents FROM watches WHERE user_id = ? AND product_id = ? AND active = 1", uid, p.id) : undefined;
  let fc = latestForecast(p.id);
  // Forecasts are deterministic and cheap; refresh stale ones on view so the page is current.
  if (!fc || Date.now() - Date.parse(fc.generated_at) > 6 * 3600_000) {
    runAs("system", null, () => generateForecast(p.id));
    fc = latestForecast(p.id);
  }
  // The viewer's own target probability is computed for them, not stored.
  const target = watch?.target_price_cents ?? null;
  const shown = fc && target != null && fc.forecast.target_price_cents !== target ? computeForecast(p.id, { targetCents: target }) : fc?.forecast;
  const { series } = dailySeries(p.id);
  const family = p.family_key
    ? all<Parameters<typeof mapProduct>[0]>("SELECT * FROM products WHERE family_key = ? AND id != ?", p.family_key, p.id).map((x) => productCard(mapProduct(x)))
    : [];
  return c.json({
    product: { ...p, specs: Object.fromEntries(Object.entries(p.specs).filter(([k]) => !k.startsWith("raw:"))) },
    category: categoryDef(p.category) ?? null,
    offers: listingsForProduct(p.id),
    history: series.map((s) => ({ day: s.day, price: s.price })),
    forecast: fc && shown ? { ...shown, id: fc.id, actor: fc.actor } : null,
    watch: watch ?? null,
    reference_prices: referencePrices(p.id),
    variants: family,
  });
});

// Requests: work handed to Grok Bot

function classify(input: string): "url" | "intent" | "search" {
  if (/^https?:\/\//i.test(input.trim())) return "url";
  const t = input.toLowerCase();
  if (/\b(find|looking for|want|need|under|below|less than|at least|with|for)\b|\$\d/.test(t) && t.split(/\s+/).length >= 4) return "intent";
  return "search";
}

type RequestInput = { input?: string; kind?: "url" | "intent" | "search"; track?: boolean; target_price_cents?: number };

/** Records a customer request and sends request.submitted (Workflow 1). Used by the request API and by sign-up/sign-in follow-ups. */
async function submitRequest(uid: string | null, { input, kind: forced, track, target_price_cents }: RequestInput, source = "customer-app") {
  const text = (input ?? "").trim();
  if (!text || text.length > 600) throw new HttpError(400, "Tell us what you're looking for (up to 600 characters).");
  const kind = forced ?? classify(text);
  if (kind === "intent" && !uid) throw new HttpError(401, "Create a free account so DealWatch can keep watching for you.");
  if (track && !uid) throw new HttpError(401, "Sign in to track products.");
  const rid = id("req");
  let watchlistId: string | null = null;
  const now = nowIso();
  if (kind === "intent") {
    const wcount = get<{ n: number }>("SELECT COUNT(*) AS n FROM watchlists WHERE user_id = ? AND status != 'failed'", uid!)!.n;
    if (wcount >= Number(process.env.WATCHLIST_LIMIT || 10)) throw new HttpError(400, "You've reached the watchlist limit.");
    watchlistId = id("wl");
    run(
      "INSERT INTO watchlists (id, user_id, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'interpreting', ?, ?)",
      watchlistId,
      uid!,
      text.slice(0, 80),
      text,
      now,
      now,
    );
  }
  run(
    "INSERT INTO requests (id, user_id, kind, input, track, target_price_cents, watchlist_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?)",
    rid,
    uid,
    kind,
    text,
    track ? 1 : 0,
    Number.isInteger(target_price_cents) && target_price_cents! > 0 ? target_price_cents! : null,
    watchlistId,
    now,
  );
  try {
    await emitEvent({
      type: "request.submitted",
      source,
      payload: { request_id: rid, kind, input: text, user_id: uid, watchlist_id: watchlistId, track: Boolean(track) },
      dedupe_key: `request:${rid}`,
    });
  } catch (err) {
    run("UPDATE requests SET status = 'failed', result = ? WHERE id = ?", JSON.stringify({ headline: "DealWatch operations is unavailable. Try again shortly.", product_ids: [] }), rid);
    if (watchlistId) run("UPDATE watchlists SET status = 'failed' WHERE id = ?", watchlistId);
    console.error("emit failed:", err);
    throw new HttpError(503, "DealWatch operations is unavailable right now. Try again shortly.");
  }
  return { request_id: rid, kind, watchlist_id: watchlistId };
}

function validTarget(target_price_cents: number | null | undefined) {
  if (target_price_cents != null && (!Number.isInteger(target_price_cents) || target_price_cents <= 0 || target_price_cents > 10_000_000))
    throw new HttpError(400, "Enter a target price above $0.");
  return target_price_cents ?? null;
}

app.post("/api/requests", async (c) => c.json(await submitRequest(userId(c), await body<RequestInput>(c), agentOf(c) ? "customer-agent" : "customer-app"), 202));

app.get("/api/requests/:id", (c) => {
  const r = get<Record<string, unknown>>("SELECT * FROM requests WHERE id = ?", c.req.param("id"));
  if (!r) throw new HttpError(404, "Request not found.");
  const uid = userId(c);
  if (r.user_id && r.user_id !== uid) throw new HttpError(404, "Request not found.");
  const result = r.result ? JSON.parse(r.result as string) : null;
  const ev = r.event_id ? get<{ status: string; executor: string | null }>("SELECT status, executor FROM events WHERE id = ?", r.event_id as string) : null;
  const steps = r.event_id
    ? all<{ tool: string; ok: number; created_at: string; actor: string }>("SELECT tool, ok, created_at, actor FROM operations WHERE event_id = ? ORDER BY id", r.event_id as string)
        .filter((o) => o.ok === 1)
        .map((o) => ({ label: customerLabel(o.tool), at: o.created_at, actor: o.actor }))
        .filter((s): s is { label: string; at: string; actor: string } => Boolean(s.label))
        .filter((s, i, a) => a.findIndex((x) => x.label === s.label) === i)
    : [];
  return c.json({
    request: { id: r.id, kind: r.kind, input: r.input, status: r.status, created_at: r.created_at, completed_at: r.completed_at },
    executor: ev?.executor ?? null,
    steps,
    result,
    products: (result?.product_ids ?? []).map((pid: string) => getProduct(pid)).filter(Boolean).map(productCard),
    watchlist_id: r.watchlist_id && get("SELECT 1 FROM watchlists WHERE id = ?", r.watchlist_id as string) ? r.watchlist_id : null,
  });
});

// Watches

app.get("/api/watches", (c) => {
  const uid = requireUser(c);
  const rows = all<{ id: string; product_id: string; target_price_cents: number | null; created_at: string }>(
    "SELECT id, product_id, target_price_cents, created_at FROM watches WHERE user_id = ? AND active = 1 ORDER BY created_at DESC",
    uid,
  );
  return c.json({ items: rows.map((w) => ({ ...w, product: productCard(getProduct(w.product_id)!) })) });
});

app.post("/api/watches", async (c) => {
  const uid = requireUser(c);
  const { product_id, target_price_cents } = await body<{ product_id?: string; target_price_cents?: number | null }>(c);
  if (!product_id || !getProduct(product_id)) throw new HttpError(400, "Unknown product.");
  return c.json({ watch_id: upsertWatch(uid, product_id, validTarget(target_price_cents)) });
});

app.delete("/api/watches/:id", (c) => {
  const uid = requireUser(c);
  run("UPDATE watches SET active = 0, updated_at = ? WHERE id = ? AND user_id = ?", nowIso(), c.req.param("id"), uid);
  return c.json({ ok: true });
});

// Dynamic watchlists

function ownWatchlist(c: Context): { uid: string; wl: NonNullable<ReturnType<typeof watchlistView>> } {
  const uid = requireUser(c);
  const wl = watchlistView(c.req.param("id")!);
  if (!wl || wl.user_id !== uid) throw new HttpError(404, "Watchlist not found.");
  return { uid, wl };
}

app.get("/api/watchlists", (c) => {
  const uid = requireUser(c);
  const rows = all<{ id: string }>("SELECT id FROM watchlists WHERE user_id = ? ORDER BY created_at DESC", uid);
  return c.json({
    items: rows.map((r) => {
      const v = watchlistView(r.id)!;
      const best = v.candidates.filter((x: any) => x.status === "match").sort((a: any, b: any) => (a.price_cents ?? 1e12) - (b.price_cents ?? 1e12))[0];
      return { ...v, match_count: v.candidates.filter((x: any) => x.status === "match").length, tracking_count: v.candidates.length, best: best ?? null };
    }),
  });
});

app.get("/api/watchlists/:id", (c) => {
  const { wl } = ownWatchlist(c);
  const spec = wl.spec as WatchlistSpec | null;
  const rows = all<{ product_id: string; status: string; fit_score: number; rationale: string; added_by: string; added_at: string }>(
    "SELECT product_id, status, fit_score, rationale, added_by, added_at FROM watchlist_candidates WHERE watchlist_id = ? ORDER BY added_at",
    wl.watchlist_id as string,
  );
  const candidates = rows.map((r) => {
    const p = getProduct(r.product_id)!;
    const live = spec ? evaluateProduct(p, spec) : null;
    const fc = latestForecast(p.id);
    return {
      ...r,
      product: productCard(p),
      live_status: live?.status ?? null,
      checks: live?.checks ?? [],
      forecast: fc
        ? {
            recommendation: fc.recommendation,
            headline: fc.forecast.headline,
            p_sale_30d: fc.p_sale_30d,
            p_target: fc.forecast.p_target_horizon,
            expected_sale_low_cents: fc.forecast.expected_sale_low_cents,
            expected_sale_high_cents: fc.forecast.expected_sale_high_cents,
            status: fc.status,
          }
        : null,
    };
  });
  const w = get<{ notify: string; created_at: string; last_evaluated_at: string | null }>("SELECT notify, created_at, last_evaluated_at FROM watchlists WHERE id = ?", wl.watchlist_id as string)!;
  const pending = get<{ id: string }>(
    "SELECT id FROM events WHERE type IN ('request.submitted','watchlist.requirements_changed') AND json_extract(payload, '$.watchlist_id') = ? AND status IN ('pending','dispatched','running') LIMIT 1",
    wl.watchlist_id as string,
  );
  return c.json({
    watchlist: { ...wl, candidates: undefined, notify: JSON.parse(w.notify), created_at: w.created_at, last_evaluated_at: w.last_evaluated_at, working: Boolean(pending) },
    category: spec ? categoryDef(spec.category) ?? null : null,
    candidates,
  });
});

app.patch("/api/watchlists/:id", async (c) => {
  const { uid, wl } = ownWatchlist(c);
  const patch = await body<{ prompt?: string; spec?: WatchlistSpec; notify?: Record<string, boolean>; status?: "active" | "paused"; title?: string }>(c);
  const now = nowIso();
  if (patch.notify) {
    const n = { newMatches: patch.notify.newMatches !== false, priceDrops: patch.notify.priceDrops !== false, targetReached: patch.notify.targetReached !== false };
    run("UPDATE watchlists SET notify = ?, updated_at = ? WHERE id = ?", JSON.stringify(n), now, wl.watchlist_id as string);
  }
  if (patch.status && ["active", "paused"].includes(patch.status)) run("UPDATE watchlists SET status = ?, updated_at = ? WHERE id = ? AND status IN ('active','paused')", patch.status, now, wl.watchlist_id as string);
  if (patch.title?.trim()) run("UPDATE watchlists SET title = ?, updated_at = ? WHERE id = ?", patch.title.trim().slice(0, 80), now, wl.watchlist_id as string);
  let requirementsChanged = false;
  let specProvided = false;
  if (patch.prompt && patch.prompt.trim() && patch.prompt.trim() !== wl.prompt) {
    run("UPDATE watchlists SET prompt = ?, updated_at = ? WHERE id = ?", patch.prompt.trim().slice(0, 600), now, wl.watchlist_id as string);
    requirementsChanged = true;
  } else if (patch.spec) {
    const spec = { ...patch.spec, must: patch.spec.must ?? [], prefer: patch.spec.prefer ?? [], stretch_pct: patch.spec.stretch_pct ?? 0.35 };
    const problems = validateSpec(spec);
    if (problems.length) throw new HttpError(400, problems.join("; "));
    run("UPDATE watchlists SET spec = ?, updated_at = ? WHERE id = ?", JSON.stringify(spec), now, wl.watchlist_id as string);
    requirementsChanged = true;
    specProvided = true;
  }
  if (requirementsChanged) {
    await emitEvent({
      type: "watchlist.requirements_changed",
      source: agentOf(c) ? "customer-agent" : "customer-app",
      payload: { watchlist_id: wl.watchlist_id, user_id: uid, spec_provided: specProvided },
    });
  }
  return c.json({ ok: true, requirements_changed: requirementsChanged });
});

app.post("/api/watchlists/:id/candidates/:pid/dismiss", (c) => {
  const { wl } = ownWatchlist(c);
  run(
    "UPDATE watchlist_candidates SET status = 'dismissed', updated_at = ?, rationale = 'Dismissed by you' WHERE watchlist_id = ? AND product_id = ?",
    nowIso(),
    wl.watchlist_id as string,
    c.req.param("pid"),
  );
  return c.json({ ok: true });
});

app.delete("/api/watchlists/:id", (c) => {
  const { wl } = ownWatchlist(c);
  run("DELETE FROM watchlist_candidates WHERE watchlist_id = ?", wl.watchlist_id as string);
  run("DELETE FROM watchlists WHERE id = ?", wl.watchlist_id as string);
  return c.json({ ok: true });
});

// Notifications

app.get("/api/notifications", (c) => {
  const uid = requireUser(c);
  return c.json({
    items: all(
      "SELECT id, kind, title, body, product_id, watchlist_id, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100",
      uid,
    ),
  });
});

app.post("/api/notifications/read", async (c) => {
  const uid = requireUser(c);
  const { ids } = await body<{ ids?: string[] }>(c);
  if (ids?.length) for (const nid of ids.slice(0, 200)) run("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL", nowIso(), nid, uid);
  else run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", nowIso(), uid);
  return c.json({ ok: true });
});

// Customers' own agents: personal keys (managed in the browser) and the MCP / REST endpoints.

const port = Number(process.env.CUSTOMER_API_PORT || 4001);
const agentBase = (process.env.PUBLIC_CUSTOMER_API_URL || `http://localhost:${port}`).replace(/\/$/, "");

app.get("/api/agent-keys", (c) => {
  const uid = requireBrowserUser(c);
  return c.json({ items: listApiKeys(uid), mcp_url: `${agentBase}/mcp`, rest_url: `${agentBase}/agent/tools`, max: MAX_API_KEYS_PER_USER });
});
app.post("/api/agent-keys", async (c) => {
  const uid = requireBrowserUser(c);
  const { name, scope } = await body<{ name?: string; scope?: ApiKeyScope }>(c);
  try {
    return c.json(createApiKey(uid, name ?? "", scope ?? "read"), 201);
  } catch (err) {
    if (err instanceof ApiKeyError) throw new HttpError(400, err.message);
    throw err;
  }
});
app.delete("/api/agent-keys/:id", (c) => {
  const uid = requireBrowserUser(c);
  if (!revokeApiKey(uid, c.req.param("id"))) throw new HttpError(404, "Key not found.");
  return c.json({ ok: true });
});

app.all("/mcp", async (c) => {
  const caller = agentCaller(c.req.header("authorization"));
  if (!caller) return c.json({ error: "unauthorized: use Authorization: Bearer <your DealWatch agent key>" }, 401);
  return handleAgentMcp(app, c.req.raw, caller);
});
app.get("/agent/tools", (c) => {
  const caller = agentCaller(c.req.header("authorization"));
  if (!caller) return c.json({ error: "unauthorized" }, 401);
  return c.json({ key: caller.keyName, scope: caller.scope, tools: agentToolSchemas(caller) });
});
app.post("/agent/tools/:name", async (c) => {
  const caller = agentCaller(c.req.header("authorization"));
  if (!caller) return c.json({ error: "unauthorized" }, 401);
  const args = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return c.json({ ok: true, result: await callAgentTool(app, caller, c.req.param("name"), args) });
  } catch (err) {
    if (err instanceof AgentError) return c.json({ ok: false, error: err.message }, 400);
    console.error("agent tool error:", err);
    return c.json({ ok: false, error: "Something went wrong." }, 500);
  }
});

serve({ fetch: app.fetch, port, hostname: process.env.BIND_HOST || "127.0.0.1" }, () => {
  console.log(`DealWatch customer API on http://127.0.0.1:${port}`);
});
