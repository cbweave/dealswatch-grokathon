/**
 * DealWatch ops backend (employee application backend).
 *  /hooks/events   signed internal webhook ingress for business events
 *  /mcp            Grok Bot's tools (MCP, Bearer OPS_TOKEN)
 *  /ops/tools      the same tools over REST (Bearer OPS_TOKEN)
 *  /api/*          supervisor API for the employee web app (session cookie)
 */
import { Hono, type Context } from "hono";
import { serve } from "@hono/node-server";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { cors } from "hono/cors";
import {
  loadEnv,
  db,
  acceptEvent,
  verifySignature,
  opsToken,
  timingSafeStringEqual,
  parseOpsAgentKeys,
  resolveOpsCaller,
  type OpsCaller,
  callTool,
  toolSchemas,
  ToolError,
  executorMode,
  publicOpsBaseUrl,
  startOpsLoops,
  monitorOnce,
  monitorLastRun,
  routineFor,
  maxRunsPerHour,
  seedSandbox,
  purgeSandbox,
  simSpeed,
  providerStatus,
  all,
  get,
  run,
  getEvent,
  markEvent,
  nowIso,
  getProduct,
  listingsForProduct,
  productCard,
  backtest,
  watchlistView,
  PLAYBOOKS,
  ROUTINE_INSTRUCTIONS,
  emitEvent,
  id,
  createSession,
  deleteSession,
  sessionSubject,
  type EventEnvelope,
} from "@dealwatch/core";
import { handleMcp } from "./mcp.ts";

loadEnv();
db();
if (process.env.SANDBOX_MARKET === "off") {
  const removed = purgeSandbox();
  if (removed) console.log(`Sandbox market off: removed ${removed} sandbox products and their simulated data`);
} else {
  const seeded = seedSandbox();
  if (seeded.products) console.log(`Seeded sandbox market: ${seeded.products} products, ${seeded.listings} listings, ${seeded.observations} synthetic observations`);
}

const app = new Hono();
const EMPLOYEE_ORIGIN = process.env.EMPLOYEE_ORIGIN || "http://localhost:5174";
app.use("/api/*", cors({ origin: EMPLOYEE_ORIGIN, credentials: true }));

// Webhook ingress

app.post("/hooks/events", async (c) => {
  const body = await c.req.text();
  if (!verifySignature(body, c.req.header("x-dealwatch-signature"))) return c.json({ error: "invalid signature" }, 401);
  let env: EventEnvelope & { id: string };
  try {
    env = JSON.parse(body);
  } catch {
    return c.json({ error: "invalid JSON" }, 400);
  }
  if (!env.id || !env.type || !env.source) return c.json({ error: "id, type and source are required" }, 400);
  try {
    const r = acceptEvent(env);
    return c.json(r, r.duplicate ? 200 : 202);
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
});

// Grok Bot and other staff agents (MCP + REST)

const isPublic = !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(publicOpsBaseUrl());
const defaultSecrets = [
  opsToken() === "dev-ops-token" && "OPS_TOKEN",
  !process.env.WEBHOOK_SECRET || process.env.WEBHOOK_SECRET === "dev-webhook-secret" ? "WEBHOOK_SECRET" : null,
  !process.env.EMPLOYEE_PASSWORD || process.env.EMPLOYEE_PASSWORD === "supervisor-local-only" ? "EMPLOYEE_PASSWORD" : null,
].filter(Boolean);
if (isPublic && defaultSecrets.length) {
  console.warn(`WARNING: PUBLIC_OPS_BASE_URL is public but ${defaultSecrets.join(", ")} still use development defaults.`);
}
const agentKeys = parseOpsAgentKeys();
for (const p of agentKeys.problems) console.warn(`OPS_AGENT_KEYS: skipped ${p}`);

/** Who is calling the ops tools: Grok Bot (OPS_TOKEN) or a named agent (OPS_AGENT_KEYS). */
function opsCaller(c: Context): OpsCaller | null {
  const h = c.req.header("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  const caller = resolveOpsCaller(token);
  // Never let the well-known development token operate a publicly reachable instance.
  if (caller?.actor === "grok-bot" && isPublic && opsToken() === "dev-ops-token") return null;
  return caller;
}

// Unauthenticated liveness check (no data), used to verify a tunnel reaches this server.
app.get("/health", (c) => c.json({ ok: true, service: "dealwatch-ops" }));

app.all("/mcp", async (c) => {
  const caller = opsCaller(c);
  if (!caller) return c.json({ error: "unauthorized" }, 401);
  return handleMcp(c.req.raw, caller);
});

app.get("/ops/tools", (c) => {
  const caller = opsCaller(c);
  if (!caller) return c.json({ error: "unauthorized" }, 401);
  return c.json({ caller: caller.actor, read_only: caller.readOnly, tools: toolSchemas({ readOnly: caller.readOnly }) });
});

app.post("/ops/tools/:name", async (c) => {
  const caller = opsCaller(c);
  if (!caller) return c.json({ error: "unauthorized" }, 401);
  const args = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return c.json({ ok: true, result: await callTool(c.req.param("name"), args, { actor: caller.actor, readOnly: caller.readOnly }) });
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message }, err instanceof ToolError ? 400 : 500);
  }
});

app.get("/healthz", (c) => c.json({ ok: true }));

// Supervisor auth

const COOKIE = "dw_employee";
function supervisor(c: Context): string | null {
  return sessionSubject("employee", getCookie(c, COOKIE));
}

app.post("/api/auth/login", async (c) => {
  const { email, password } = (await c.req.json().catch(() => ({}))) as { email?: string; password?: string };
  const expectedEmail = process.env.EMPLOYEE_EMAIL || "supervisor@dealwatch.local";
  const expectedPassword = process.env.EMPLOYEE_PASSWORD || "supervisor-local-only";
  if (!email || !password || !timingSafeStringEqual(email.toLowerCase(), expectedEmail.toLowerCase()) || !timingSafeStringEqual(password, expectedPassword)) {
    return c.json({ error: "Invalid email or password" }, 401);
  }
  const token = createSession("employee", expectedEmail, 7);
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", path: "/", maxAge: 7 * 86400 });
  return c.json({ email: expectedEmail });
});

app.post("/api/auth/logout", (c) => {
  deleteSession(getCookie(c, COOKIE));
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ ok: true });
});

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/auth/login") return next();
  const who = supervisor(c);
  if (!who) return c.json({ error: "unauthorized" }, 401);
  c.set("supervisor" as never, who as never);
  return next();
});

app.get("/api/auth/me", (c) => c.json({ email: supervisor(c) }));

// Overview

app.get("/api/overview", (c) => {
  const since24 = new Date(Date.now() - 86_400_000).toISOString();
  const count = (sql: string, ...p: string[]) => get<{ n: number }>(sql, ...p)!.n;
  const mode = executorMode();
  return c.json({
    executor: {
      mode,
      label: mode === "webhook" ? "Grok Bot (routine webhooks)" : "In-process stand-in (Grok Bot not connected)",
      routines: { onboarding: Boolean(routineFor("onboarding")), market: Boolean(routineFor("market")) },
      max_runs_per_hour: maxRunsPerHour(),
      public_ops_base_url: publicOpsBaseUrl(),
    },
    kpis: {
      customers: count("SELECT COUNT(*) AS n FROM users"),
      products: count("SELECT COUNT(*) AS n FROM products"),
      listings: count("SELECT COUNT(*) AS n FROM listings WHERE active = 1"),
      observations: count("SELECT COUNT(*) AS n FROM price_observations"),
      synthetic_observations: count("SELECT COUNT(*) AS n FROM price_observations WHERE synthetic = 1"),
      watches: count("SELECT COUNT(*) AS n FROM watches WHERE active = 1"),
      watchlists: count("SELECT COUNT(*) AS n FROM watchlists WHERE status = 'active'"),
      forecasts_24h: count("SELECT COUNT(*) AS n FROM forecasts WHERE generated_at >= ?", since24),
      notifications_24h: count("SELECT COUNT(*) AS n FROM notifications WHERE created_at >= ?", since24),
      requests_24h: count("SELECT COUNT(*) AS n FROM requests WHERE created_at >= ?", since24),
      operations_24h: count("SELECT COUNT(*) AS n FROM operations WHERE created_at >= ?", since24),
      failed_ops_24h: count("SELECT COUNT(*) AS n FROM operations WHERE ok = 0 AND created_at >= ?", since24),
    },
    queue: {
      pending: count("SELECT COUNT(*) AS n FROM events WHERE status = 'pending'"),
      in_progress: count("SELECT COUNT(*) AS n FROM events WHERE status IN ('dispatched','running')"),
      failed_24h: count("SELECT COUNT(*) AS n FROM events WHERE status = 'failed' AND created_at >= ?", since24),
    },
    integrations: all("SELECT * FROM integrations ORDER BY name"),
    providers: providerStatus(),
    monitor: { last_run: monitorLastRun(), interval_sec: Number(process.env.MONITOR_INTERVAL_SEC || "300"), sim_speed: simSpeed() },
  });
});

// Activity feed (operations). Poll with ?after=<id>.

app.get("/api/feed", (c) => {
  const after = Number(c.req.query("after") || "0");
  const limit = Math.min(200, Number(c.req.query("limit") || "60"));
  const rows = all<Record<string, unknown>>(
    `SELECT o.id, o.event_id, o.actor, o.tool, o.summary, o.ok, o.error, o.duration_ms, o.created_at, e.type AS event_type, e.workflow
     FROM operations o LEFT JOIN events e ON e.id = o.event_id
     WHERE o.id > ? ORDER BY o.id DESC LIMIT ?`,
    after,
    limit,
  );
  return c.json({ items: rows });
});

// Workflows (events)

app.get("/api/events", (c) => {
  const status = c.req.query("status");
  const workflow = c.req.query("workflow");
  const where: string[] = [];
  const params: string[] = [];
  if (status) {
    where.push("status = ?");
    params.push(status);
  }
  if (workflow) {
    where.push("workflow = ?");
    params.push(workflow);
  }
  const rows = all<Record<string, unknown>>(
    `SELECT e.id, e.type, e.workflow, e.source, e.status, e.attempts, e.executor, e.summary, e.error, e.created_at, e.dispatched_at, e.started_at, e.completed_at,
       (SELECT COUNT(*) FROM operations o WHERE o.event_id = e.id) AS steps
     FROM events e ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY e.created_at DESC LIMIT 200`,
    ...params,
  );
  return c.json({ items: rows });
});

app.get("/api/events/:id", (c) => {
  const ev = getEvent(c.req.param("id"));
  if (!ev) return c.json({ error: "not found" }, 404);
  const ops = all<Record<string, unknown>>("SELECT * FROM operations WHERE event_id = ? ORDER BY id", ev.id);
  const notifications = all("SELECT id, user_id, kind, title, created_at FROM notifications WHERE event_id = ?", ev.id);
  return c.json({ event: ev, operations: ops.map((o) => ({ ...o, input: safeJson(o.input as string) })), notifications, playbook: PLAYBOOKS[ev.type] });
});

app.post("/api/events/:id/retry", (c) => {
  const ev = getEvent(c.req.param("id"));
  if (!ev) return c.json({ error: "not found" }, 404);
  if (!["failed", "dispatched", "running"].includes(ev.status)) return c.json({ error: `Can't retry a ${ev.status} event` }, 400);
  markEvent(ev.id, { status: "pending", error: null, next_attempt_at: nowIso(), attempts: 0 });
  if (typeof ev.payload.request_id === "string") run("UPDATE requests SET status = 'working', completed_at = NULL WHERE id = ?", ev.payload.request_id);
  run(
    "INSERT INTO operations (event_id, actor, tool, summary, ok, created_at) VALUES (?, 'supervisor', 'retry_event', ?, 1, ?)",
    ev.id,
    `Supervisor ${supervisor(c)} re-queued the workflow`,
    nowIso(),
  );
  return c.json({ ok: true });
});

app.post("/api/monitor/run", async (c) => c.json(await monitorOnce()));

// Catalog, watchlists, forecasts, notifications, customers

app.get("/api/products", (c) => {
  const rows = all<{ id: string }>("SELECT id FROM products ORDER BY updated_at DESC LIMIT 500");
  return c.json({
    items: rows.map((r) => {
      const p = getProduct(r.id)!;
      const card = productCard(p);
      const watchers = get<{ n: number }>("SELECT COUNT(*) AS n FROM watches WHERE product_id = ? AND active = 1", r.id)!.n;
      const lists = get<{ n: number }>("SELECT COUNT(*) AS n FROM watchlist_candidates WHERE product_id = ? AND status IN ('match','over_budget')", r.id)!.n;
      return { ...card, created_by: p.created_by, source: p.source, watchers, watchlists: lists, updated_at: p.updated_at };
    }),
  });
});

app.get("/api/products/:id", (c) => {
  const p = getProduct(c.req.param("id"));
  if (!p) return c.json({ error: "not found" }, 404);
  const forecasts = all<Record<string, unknown>>(
    "SELECT id, generated_at, status, recommendation, confidence, p_sale_30d, price_at_generation_cents, actor, event_id, evaluation FROM forecasts WHERE product_id = ? ORDER BY generated_at DESC LIMIT 30",
    p.id,
  );
  return c.json({ product: p, listings: listingsForProduct(p.id), forecasts, backtest: backtest(p.id) });
});

app.get("/api/watchlists", (c) => {
  const rows = all<{ id: string; user_id: string; created_at: string; last_evaluated_at: string | null }>(
    "SELECT id, user_id, created_at, last_evaluated_at FROM watchlists ORDER BY updated_at DESC LIMIT 200",
  );
  return c.json({
    items: rows.map((r) => ({
      ...watchlistView(r.id),
      customer: get<{ name: string; email: string }>("SELECT name, email FROM users WHERE id = ?", r.user_id),
      created_at: r.created_at,
      last_evaluated_at: r.last_evaluated_at,
    })),
  });
});

let accuracyCache: { at: number; data: unknown } | null = null;
app.get("/api/forecasts", (c) => {
  const recent = all<Record<string, unknown>>(
    `SELECT f.id, f.product_id, p.name, f.generated_at, f.status, f.recommendation, f.confidence, f.p_sale_30d, f.price_at_generation_cents, f.actor, f.event_id, f.evaluation
     FROM forecasts f JOIN products p ON p.id = f.product_id ORDER BY f.generated_at DESC LIMIT 150`,
  ).map((r) => ({ ...r, evaluation: safeJson(r.evaluation as string) }));
  const evaluated = all<{ evaluation: string }>("SELECT evaluation FROM forecasts WHERE evaluation IS NOT NULL").map((r) => JSON.parse(r.evaluation));
  const live = evaluated.length
    ? { count: evaluated.length, brier: evaluated.reduce((n, e) => n + e.brier, 0) / evaluated.length, sale_rate: evaluated.filter((e) => e.sale_occurred).length / evaluated.length }
    : { count: 0, brier: null, sale_rate: null };
  if (!accuracyCache || Date.now() - accuracyCache.at > 10 * 60_000) {
    const pts: { p30: number; sale: boolean }[] = [];
    for (const p of all<{ id: string }>("SELECT id FROM products")) pts.push(...backtest(p.id).points);
    const base = pts.length ? pts.filter((p) => p.sale).length / pts.length : null;
    const brier = pts.length ? pts.reduce((n, p) => n + (p.p30 - (p.sale ? 1 : 0)) ** 2, 0) / pts.length : null;
    const clim = pts.length && base != null ? pts.reduce((n, p) => n + (base - (p.sale ? 1 : 0)) ** 2, 0) / pts.length : null;
    const buckets = [0, 0.2, 0.4, 0.6, 0.8].map((lo) => {
      const hi = lo + 0.2 + (lo === 0.8 ? 0.01 : 0);
      const b = pts.filter((p) => p.p30 >= lo && p.p30 < hi);
      return { range: [lo, Math.min(1, hi)], n: b.length, predicted: b.length ? b.reduce((n, p) => n + p.p30, 0) / b.length : null, observed: b.length ? b.filter((p) => p.sale).length / b.length : null };
    });
    accuracyCache = { at: Date.now(), data: { points: pts.length, base_rate: base, brier, climatology_brier: clim, skill: brier != null && clim ? 1 - brier / clim : null, calibration: buckets } };
  }
  return c.json({ recent, live_evaluation: live, backtest: accuracyCache.data });
});

app.get("/api/notifications", (c) =>
  c.json({
    items: all(
      `SELECT n.*, u.name AS customer_name, p.name AS product_name FROM notifications n JOIN users u ON u.id = n.user_id
       LEFT JOIN products p ON p.id = n.product_id ORDER BY n.created_at DESC LIMIT 200`,
    ),
  }),
);

app.get("/api/customers", (c) =>
  c.json({
    items: all(
      `SELECT u.id, u.name, u.email, u.created_at,
         (SELECT COUNT(*) FROM watches w WHERE w.user_id = u.id AND w.active = 1) AS watches,
         (SELECT COUNT(*) FROM watchlists w WHERE w.user_id = u.id) AS watchlists,
         (SELECT COUNT(*) FROM notifications n WHERE n.user_id = u.id) AS notifications,
         (SELECT COUNT(*) FROM requests r WHERE r.user_id = u.id) AS requests
       FROM users u ORDER BY u.created_at DESC LIMIT 500`,
    ),
  }),
);

app.get("/api/requests", (c) =>
  c.json({
    items: all<Record<string, unknown>>(
      `SELECT r.id, r.kind, r.input, r.status, r.created_at, r.completed_at, r.event_id, r.result, u.name AS customer_name
       FROM requests r LEFT JOIN users u ON u.id = r.user_id ORDER BY r.created_at DESC LIMIT 200`,
    ).map((r) => ({ ...r, result: safeJson(r.result as string) })),
  }),
);

app.get("/api/settings", (c) =>
  c.json({
    public_url: publicOpsBaseUrl(),
    is_public: isPublic,
    default_secrets: defaultSecrets,
    routine_instructions: ROUTINE_INSTRUCTIONS,
    grok_bot: get(
      `SELECT MAX(created_at) AS last_seen, SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END) AS ops_24h FROM operations WHERE actor = 'grok-bot'`,
      new Date(Date.now() - 86400_000).toISOString(),
    ),
    mode: executorMode(),
    mcp_url: `${publicOpsBaseUrl().replace(/\/ops$/, "")}/mcp`,
    agent_keys: agentKeys.keys.map((k) => ({
      name: k.name,
      read_only: k.readOnly,
      last_seen: get<{ t: string | null }>("SELECT MAX(created_at) AS t FROM operations WHERE actor = ?", `agent:${k.name}`)?.t ?? null,
    })),
    agent_key_problems: agentKeys.problems,
    rest_tools_url: `${publicOpsBaseUrl()}/tools`,
    routines: {
      onboarding: { configured: Boolean(routineFor("onboarding")) },
      market: { configured: Boolean(routineFor("market")) },
    },
    tools: toolSchemas().map((t) => ({ name: t.name, description: t.description })),
    playbooks: PLAYBOOKS,
  }),
);

/** Checks what Grok Bot will hit: the public URL, through any tunnel, with the ops token. */
app.post("/api/setup/check", async (c) => {
  const base = publicOpsBaseUrl();
  const out: { public: boolean; health: string; tools: string; tool_count: number | null } = { public: isPublic, health: "", tools: "", tool_count: null };
  try {
    const h = await fetch(`${base.replace(/\/ops$/, "")}/health`, { signal: AbortSignal.timeout(8000) });
    out.health = h.ok ? "ok" : `responded ${h.status}`;
  } catch (err) {
    out.health = `unreachable (${(err as Error).message})`;
  }
  try {
    const t = await fetch(`${base}/tools`, { headers: { authorization: `Bearer ${opsToken()}` }, signal: AbortSignal.timeout(8000) });
    if (t.ok) {
      out.tools = "ok";
      out.tool_count = ((await t.json()) as { tools: unknown[] }).tools.length;
    } else out.tools = t.status === 401 ? "rejected the token (on a public URL, set a non-default OPS_TOKEN)" : `responded ${t.status}`;
  } catch (err) {
    out.tools = `unreachable (${(err as Error).message})`;
  }
  return c.json(out);
});

/** Starts a real onboarding workflow (a guest product search) so a supervisor can watch Grok Bot handle it. */
app.post("/api/setup/test-run", async (c) => {
  const { input } = (await c.req.json().catch(() => ({}))) as { input?: string };
  const text = (input ?? "").trim().slice(0, 200) || "Keychron Q1 HE";
  const rid = id("req");
  run("INSERT INTO requests (id, user_id, kind, input, track, status, created_at) VALUES (?, NULL, 'search', ?, 0, 'queued', ?)", rid, text, nowIso());
  const r = await emitEvent({
    type: "request.submitted",
    source: "ops-console",
    payload: { request_id: rid, kind: "search", input: text, user_id: null, watchlist_id: null, track: false },
    dedupe_key: `request:${rid}`,
  });
  return c.json({ event_id: r.id, request_id: rid });
});

function safeJson(s: string | null | undefined): unknown {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

const port = Number(process.env.EMPLOYEE_API_PORT || 4002);
serve({ fetch: app.fetch, port, hostname: process.env.BIND_HOST || "127.0.0.1" }, () => {
  console.log(`DealWatch ops API on http://127.0.0.1:${port}  (executor: ${executorMode()})`);
});
if (process.env.OPS_LOOPS !== "off") startOpsLoops();
