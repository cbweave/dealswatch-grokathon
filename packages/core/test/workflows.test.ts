/**
 * End-to-end tests of both required workflows through the real event path:
 * signed webhook -> ingress -> outbox -> dispatcher -> executor (in-process stand-in) -> tools.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";

process.env.GROK_BOT_MODE = "inprocess";
// Tests never touch live retailers.
process.env.SHOPIFY = "off";
process.env.STEAM = "off";
process.env.JSONLD_FETCH = "off";
process.env.CHEAPSHARK = "off";
process.env.WEBHOOK_SECRET = "test-secret";

const core = await import("../src/index.ts");
const {
  resetDbForTests,
  seedSandbox,
  acceptEvent,
  verifySignature,
  emitEvent,
  dispatchOnce,
  standInIdle,
  all,
  get,
  run,
  id,
  nowIso,
  hashPassword,
  DEFAULT_PREFS,
  recordObservation,
  marketEventFor,
  bestOffer,
  listingsForProduct,
} = core;

let server: Server;

before(async () => {
  resetDbForTests(":memory:");
  seedSandbox(Date.parse("2026-11-30T12:00:00Z"));
  // Minimal ingress identical to the ops API's /hooks/events.
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (!verifySignature(body, req.headers["x-dealwatch-signature"] as string)) {
        res.writeHead(401).end();
        return;
      }
      const r = acceptEvent(JSON.parse(body));
      res.writeHead(202, { "content-type": "application/json" }).end(JSON.stringify(r));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.INTERNAL_HOOKS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks/events`;
});

after(() => server.close());

async function drain() {
  for (let i = 0; i < 10; i++) {
    const n = await dispatchOnce();
    await standInIdle();
    if (n === 0) break;
  }
}

function makeUser(): string {
  const uid = id("usr");
  run(
    "INSERT INTO users (id, email, name, password_hash, prefs, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    uid,
    `${uid}@example.com`,
    "Test",
    hashPassword("password123"),
    JSON.stringify(DEFAULT_PREFS),
    nowIso(),
  );
  return uid;
}

async function submitIntent(uid: string, text: string): Promise<{ requestId: string; watchlistId: string }> {
  const requestId = id("req");
  const watchlistId = id("wl");
  run("INSERT INTO watchlists (id, user_id, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'interpreting', ?, ?)", watchlistId, uid, text, text, nowIso(), nowIso());
  run("INSERT INTO requests (id, user_id, kind, input, status, created_at) VALUES (?, ?, 'intent', ?, 'queued', ?)", requestId, uid, text, nowIso());
  await emitEvent({ type: "request.submitted", source: "test", payload: { request_id: requestId, kind: "intent", input: text, user_id: uid, watchlist_id: watchlistId } });
  await drain();
  return { requestId, watchlistId };
}

test("webhook ingress rejects unsigned events", () => {
  assert.equal(verifySignature("{}", "t=1,v1=deadbeef"), false);
  assert.equal(verifySignature("{}", undefined), false);
});

test("workflow 1: a purchasing intention becomes an active dynamic watchlist", async () => {
  const uid = makeUser();
  const { requestId, watchlistId } = await submitIntent(uid, "Find me a 1440p OLED monitor with at least a 240 Hz refresh rate for under $500");
  const req = get<{ status: string; result: string }>("SELECT status, result FROM requests WHERE id = ?", requestId)!;
  assert.equal(req.status, "completed");
  const wl = get<{ status: string; spec: string }>("SELECT status, spec FROM watchlists WHERE id = ?", watchlistId)!;
  assert.equal(wl.status, "active");
  const spec = JSON.parse(wl.spec);
  assert.equal(spec.category, "monitor");
  assert.equal(spec.budget_cents, 50000);
  const cands = all<{ product_id: string; status: string }>("SELECT product_id, status FROM watchlist_candidates WHERE watchlist_id = ?", watchlistId);
  assert.ok(cands.length >= 3, "tracks several fitting monitors");
  for (const c of cands) {
    const p = get<{ specs: string }>("SELECT specs FROM products WHERE id = ?", c.product_id)!;
    const s = JSON.parse(p.specs);
    assert.equal(s.panel, "OLED");
    assert.ok(s.refresh_hz >= 240);
    assert.equal(s.resolution, "1440p");
  }
  const ev = get<{ status: string; executor: string }>("SELECT status, executor FROM events WHERE type = 'request.submitted' ORDER BY created_at DESC LIMIT 1")!;
  assert.equal(ev.status, "completed");
  assert.equal(ev.executor, "inprocess");
  assert.ok(get("SELECT 1 FROM forecasts WHERE event_id IS NOT NULL"), "forecasts were generated during the workflow");
});

test("workflow 2: a price drop into budget updates the watchlist and notifies the customer", async () => {
  const uid = makeUser();
  const { watchlistId } = await submitIntent(uid, "Find me a 1440p OLED monitor with at least a 240 Hz refresh rate for under $500");
  const over = all<{ product_id: string }>("SELECT product_id FROM watchlist_candidates WHERE watchlist_id = ? AND status = 'over_budget'", watchlistId);
  assert.ok(over.length > 0, "an over-budget candidate exists");
  const pid = over[0].product_id;
  // Known starting point: every new listing in stock, above budget.
  for (const l of listingsForProduct(pid).filter((x) => x.condition === "new")) recordObservation(l.id, 60000, true, "test", { synthetic: true });
  const listing = listingsForProduct(pid).find((l) => l.condition === "new")!;
  const before = bestOffer(pid)!.current_price_cents!;
  const change = recordObservation(listing.id, 46999, true, "test", { synthetic: true });
  assert.ok(before > 46999);
  assert.equal(await marketEventFor(change), "emitted");
  await drain();
  const cand = get<{ status: string }>("SELECT status FROM watchlist_candidates WHERE watchlist_id = ? AND product_id = ?", watchlistId, pid)!;
  assert.equal(cand.status, "match");
  const n = all<{ kind: string; title: string }>("SELECT kind, title FROM notifications WHERE user_id = ? AND product_id = ?", uid, pid);
  assert.equal(n.length, 1);
  assert.match(n[0].title, /budget|lowest|\$/i);
  const ev = get<{ status: string; summary: string }>("SELECT status, summary FROM events WHERE type = 'price.changed' ORDER BY created_at DESC LIMIT 1")!;
  assert.equal(ev.status, "completed");

  // The same opportunity again must not notify twice.
  const again = recordObservation(listing.id, 49999, true, "test", { synthetic: true });
  await marketEventFor(again);
  const back = recordObservation(listing.id, 46999, true, "test", { synthetic: true });
  await marketEventFor(back);
  await drain();
  assert.equal(all("SELECT 1 FROM notifications WHERE user_id = ? AND product_id = ?", uid, pid).length, 1, "no duplicate notification");
});

test("workflow 2: a target price on a watched product triggers a target_reached alert", async () => {
  const uid = makeUser();
  const pid = get<{ id: string }>("SELECT id FROM products WHERE name LIKE 'Wooting 80HE%'")!.id;
  run("INSERT INTO watches (id, user_id, product_id, target_price_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", id("wch"), uid, pid, 15000, nowIso(), nowIso());
  const listing = listingsForProduct(pid).find((l) => l.condition === "new")!;
  const change = recordObservation(listing.id, 14499, true, "test", { synthetic: true });
  assert.equal(await marketEventFor(change), "emitted");
  await drain();
  const n = get<{ kind: string }>("SELECT kind FROM notifications WHERE user_id = ? AND product_id = ?", uid, pid);
  assert.equal(n?.kind, "target_reached");
});

test("a variant is a separate product (no cross-variant identity)", () => {
  const rows = all<{ identity_key: string; family_key: string }>("SELECT identity_key, family_key FROM products WHERE family_key = 'lenovo-legion-5-gen9'");
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].identity_key, rows[1].identity_key);
});

test("send_notification refuses watchlists that belong to another customer", async () => {
  const a = makeUser();
  const b = makeUser();
  const { watchlistId } = await submitIntent(a, "Find me a mechanical keyboard with Hall effect switches under $100");
  await assert.rejects(
    core.callTool("send_notification", { user_id: b, kind: "new_match", title: "x", body: "y", watchlist_id: watchlistId }, { actor: "grok-bot" }),
    /does not belong/,
  );
});

test("tools refuse to mark a product as a match when it fails a hard requirement", async () => {
  const uid = makeUser();
  const { watchlistId } = await submitIntent(uid, "Find me a wireless gaming mouse weighing under 60 grams for less than $80");
  const heavy = get<{ id: string }>("SELECT id FROM products WHERE name LIKE 'Logitech G305%'")!.id;
  const r: any = await core.callTool(
    "update_watchlist_candidates",
    { watchlist_id: watchlistId, candidates: [{ product_id: heavy, status: "match", rationale: "test" }] },
    { actor: "grok-bot" },
  );
  assert.equal(r.applied.length, 0);
  assert.equal(r.not_applied.length, 1);
  assert.match(r.not_applied[0].reason, /fails requirements/);
});

test("monitor only spends a Grok Bot run when the product could matter to someone", async () => {
  const uid = makeUser();
  await submitIntent(uid, "Find me a wireless gaming mouse weighing under 60 grams for less than $80");
  // G305 is 99 g: it can never fit, nobody watches it -> no event.
  const g305 = get<{ id: string }>("SELECT id FROM products WHERE name LIKE 'Logitech G305%'")!.id;
  const l = listingsForProduct(g305).find((x) => x.condition === "new")!;
  const c = recordObservation(l.id, Math.round(l.current_price_cents! * 0.7), true, "test", { synthetic: true });
  assert.equal(await marketEventFor(c), "ignored");
  // A price increase never starts a run.
  const up = recordObservation(l.id, l.current_price_cents! * 2, true, "test", { synthetic: true });
  assert.equal(await marketEventFor(up), "ignored");
});

test("price rises keep budget status true, so a later drop is recognized as coming within budget", async () => {
  const uid = makeUser();
  const { watchlistId } = await submitIntent(uid, "Find me a noise cancelling headphones under $300");
  const m = all<{ product_id: string }>("SELECT product_id FROM watchlist_candidates WHERE watchlist_id = ? AND status = 'match'", watchlistId);
  assert.ok(m.length > 0);
  const pid = m[0].product_id;
  // Every new listing goes above budget (sale ended).
  for (const l of listingsForProduct(pid).filter((x) => x.condition === "new")) {
    await marketEventFor(recordObservation(l.id, 32999, true, "test", { synthetic: true }));
  }
  await drain();
  assert.equal(get<{ status: string }>("SELECT status FROM watchlist_candidates WHERE watchlist_id = ? AND product_id = ?", watchlistId, pid)!.status, "over_budget");
  // Back under budget -> Grok Bot (stand-in) moves it to match and tells the customer.
  const l = listingsForProduct(pid).find((x) => x.condition === "new")!;
  assert.equal(await marketEventFor(recordObservation(l.id, 26999, true, "test", { synthetic: true })), "emitted");
  await drain();
  assert.equal(get<{ status: string }>("SELECT status FROM watchlist_candidates WHERE watchlist_id = ? AND product_id = ?", watchlistId, pid)!.status, "match");
  const n = get<{ kind: string }>("SELECT kind FROM notifications WHERE user_id = ? AND product_id = ?", uid, pid);
  assert.equal(n?.kind, "target_reached");
});

test("stand-in work interrupted by a restart is re-queued and finished", async () => {
  const uid = makeUser();
  const requestId = id("req");
  run("INSERT INTO requests (id, user_id, kind, input, status, created_at) VALUES (?, ?, 'search', 'astro bot', 'working', ?)", requestId, uid, nowIso());
  const evId = id("evt");
  acceptEvent({ id: evId, type: "request.submitted", source: "test", payload: { request_id: requestId, kind: "search", input: "astro bot", user_id: uid } });
  run("UPDATE events SET status = 'dispatched', executor = 'inprocess' WHERE id = ?", evId); // as if the process died mid-run
  process.env.MONITOR_INTERVAL_SEC = "0";
  const stop = core.startOpsLoops();
  stop();
  assert.equal(get<{ status: string }>("SELECT status FROM events WHERE id = ?", evId)!.status, "pending");
  await drain();
  assert.equal(get<{ status: string }>("SELECT status FROM events WHERE id = ?", evId)!.status, "completed");
  assert.equal(get<{ status: string }>("SELECT status FROM requests WHERE id = ?", requestId)!.status, "completed");
});

test("MCP schemas require event_id for the event lifecycle tools", () => {
  const schemas = core.toolSchemas();
  for (const name of ["get_event", "complete_event", "fail_event"]) {
    assert.ok((schemas.find((s) => s.name === name)!.inputSchema.required as string[]).includes("event_id"), name);
  }
  assert.equal(schemas.length, 17);
});
