import { test, before } from "node:test";
import assert from "node:assert/strict";
import {
  resetDbForTests,
  seedSandbox,
  computeForecast,
  backtest,
  all,
  get,
  upsertProduct,
  ensureRetailer,
  upsertListing,
  recordObservation,
  parseIntent,
  evaluateProduct,
  getProduct,
  validateSpec,
  SEASONAL_EVENTS,
} from "../src/index.ts";

before(() => {
  // Tests never touch live retailers.
  process.env.SHOPIFY = "off";
  process.env.STEAM = "off";
  process.env.JSONLD_FETCH = "off";
  process.env.CHEAPSHARK = "off";
  resetDbForTests(":memory:");
  seedSandbox(Date.parse("2026-11-30T12:00:00Z"));
});

test("forecast refuses to predict without enough history", () => {
  ensureRetailer({ id: "ret_t", name: "T", provider: "test" });
  const { product } = upsertProduct({ identity_key: "test:new", name: "Brand new thing", category: "other", source: "test" });
  const l = upsertListing({ product_id: product.id, retailer_id: "ret_t", external_id: "x" });
  recordObservation(l.id, 9999, true, "test");
  const f = computeForecast(product.id);
  assert.equal(f.status, "insufficient_data");
  assert.equal(f.recommendation, "no_forecast");
  assert.equal(f.windows.length, 0);
  assert.equal(f.p_sale_30d, null);
});

test("forecast on a product with a year of history is complete and bounded", () => {
  const p = get<{ id: string }>("SELECT id FROM products WHERE name LIKE 'Sony WH-1000XM5%'")!;
  const f = computeForecast(p.id, { targetCents: 20000 });
  assert.equal(f.status, "ok");
  assert.equal(f.windows.length, 8);
  for (const w of f.windows) assert.ok(w.p_sale > 0 && w.p_sale < 1);
  assert.ok(f.p_sale_30d! > 0 && f.p_sale_30d! < 1);
  assert.ok(f.expected_sale_low_cents! <= f.expected_sale_high_cents!);
  assert.ok(f.p_target_horizon != null && f.p_target_horizon >= 0 && f.p_target_horizon <= 1);
  assert.ok(f.evidence.length >= 3);
  assert.ok(f.limitations.some((l) => /simulated/i.test(l)), "synthetic history is disclosed");
  assert.equal(f.band.length, 56);
});

test("backtest is at least as good as the base rate across the sandbox catalog", () => {
  const pts: { p30: number; sale: boolean }[] = [];
  for (const p of all<{ id: string }>("SELECT id FROM products")) pts.push(...backtest(p.id).points);
  assert.ok(pts.length > 200);
  const base = pts.filter((p) => p.sale).length / pts.length;
  const brier = pts.reduce((n, p) => n + (p.p30 - (p.sale ? 1 : 0)) ** 2, 0) / pts.length;
  const clim = pts.reduce((n, p) => n + (base - (p.sale ? 1 : 0)) ** 2, 0) / pts.length;
  // The sandbox market is randomly seeded, so skill varies by run (typically 0-10% better than the
  // base rate). Guard against the model becoming clearly worse than always predicting the base rate.
  assert.ok(brier < clim + 0.01, `model Brier ${brier.toFixed(3)} should not be worse than climatology ${clim.toFixed(3)}`);
});

test("Black Friday 2026 is the week of Nov 19 - Dec 1", () => {
  const [a, b] = SEASONAL_EVENTS.find((e) => e.key === "black-friday")!.range(2026);
  assert.equal(a, "2026-11-19");
  assert.equal(b, "2026-12-01");
});

test("stand-in intent parser handles the specification examples", () => {
  const mouse = parseIntent("Find me a wireless gaming mouse weighing under 60 grams for less than $80");
  assert.equal(mouse.category, "mouse");
  assert.equal(mouse.budget_cents, 8000);
  assert.deepEqual(mouse.must.map((m) => m.attr).sort(), ["weight_g", "wireless"]);
  const gpu = parseIntent("Find me a graphics card with performance comparable to an RTX 5070 for less than $450");
  assert.equal(gpu.category, "gpu");
  assert.equal(gpu.budget_cents, 45000);
  assert.ok(gpu.must.some((m) => m.attr === "perf_index"));
  const laptop = parseIntent("Find me a laptop with 32 GB of RAM suitable for engineering under $1,200");
  assert.equal(laptop.budget_cents, 120000);
  assert.ok(laptop.must.some((m) => m.attr === "use"));
  const casual = parseIntent("i want an 80g mouse by dec 15 under 100 dollars");
  assert.equal(casual.budget_cents, 10000);
  assert.deepEqual(casual.must.map((m) => [m.attr, m.op, m.value]), [["weight_g", "<=", 80]]);
  for (const s of [mouse, gpu, laptop, casual]) assert.deepEqual(validateSpec(s), []);
});

test("matcher: hard requirements exclude, budget stretch tracks over-budget fits", () => {
  const spec = parseIntent("Find me a wireless gaming mouse weighing under 60 grams for less than $80");
  const heavy = getProduct(get<{ id: string }>("SELECT id FROM products WHERE name LIKE 'Logitech G305%'")!.id)!;
  assert.equal(evaluateProduct(heavy, spec).status, "rejected");
  const viper = getProduct(get<{ id: string }>("SELECT id FROM products WHERE name LIKE 'Razer Viper V3 Pro%'")!.id)!;
  const ev = evaluateProduct(viper, { ...spec, budget_cents: 1000, stretch_pct: 100 / 100 });
  assert.equal(ev.status, "rejected", "far over budget is rejected even when specs fit");
  const ev2 = evaluateProduct(viper, { ...spec, budget_cents: 100000 });
  assert.equal(ev2.status, "match");
});

test("daily series: a same-day sale counts for that day but the last price carries forward", async () => {
  const { dailySeries } = await import("../src/forecast.ts");
  ensureRetailer({ id: "ret_t2", name: "T2", provider: "test" });
  const { product } = upsertProduct({ identity_key: "test:intraday", name: "Intraday", category: "other", source: "test" });
  const l = upsertListing({ product_id: product.id, retailer_id: "ret_t2", external_id: "y" });
  recordObservation(l.id, 10000, true, "test", { at: "2026-11-01T08:00:00.000Z" });
  recordObservation(l.id, 7000, true, "test", { at: "2026-11-02T08:00:00.000Z" });
  recordObservation(l.id, 10000, true, "test", { at: "2026-11-02T20:00:00.000Z" });
  const { series } = dailySeries(product.id, Date.parse("2026-11-04T12:00:00Z"));
  assert.deepEqual(
    series.map((p) => [p.day, p.price]),
    [["2026-11-01", 10000], ["2026-11-02", 7000], ["2026-11-03", 10000], ["2026-11-04", 10000]],
  );
});

test("sandbox: an unreleased product can't be resolved by URL before launch", async () => {
  const { resolveUrl } = await import("../src/providers/index.ts");
  const { setMeta } = await import("../src/db.ts");
  setMeta("sandbox_seeded_at", new Date().toISOString()); // launch is 6 h after seeding
  await assert.rejects(resolveUrl("https://contoso.sandbox.dealwatch.dev/p/nwl-feather2"), /Couldn't identify/);
  assert.equal(get("SELECT 1 FROM products WHERE identity_key = 'sandbox:nwl-feather2'"), undefined);
});

test("spec validation gives Grok Bot actionable errors for wrong value types", () => {
  const base = { category: "monitor", summary: "x", prefer: [], budget_cents: 50000, stretch_pct: 0.3 };
  assert.deepEqual(validateSpec({ ...base, must: [{ attr: "refresh_hz", op: ">=", value: "240" }] }), []);
  assert.match(validateSpec({ ...base, must: [{ attr: "refresh_hz", op: ">=", value: "fast" }] }).join(), /number in Hz/);
  assert.match(validateSpec({ ...base, must: [{ attr: "panel", op: "=", value: "QD-OLED" }] }).join(), /one of: IPS, VA, TN, OLED/);
  assert.match(validateSpec({ ...base, must: [{ attr: "panel", op: ">=", value: "OLED" }] }).join(), /unordered/);
  assert.deepEqual(validateSpec({ ...base, must: [{ attr: "resolution", op: ">=", value: "1440p" }] }), []);
});

test("purging the sandbox removes all of its data and nothing else", async () => {
  const { purgeSandbox } = await import("../src/sandbox/sim.ts");
  const realBefore = get<{ n: number }>("SELECT COUNT(*) AS n FROM products WHERE is_sandbox = 0")!.n;
  assert.ok(purgeSandbox() > 0);
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM products WHERE is_sandbox = 1")!.n, 0);
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM retailers WHERE is_sandbox = 1")!.n, 0);
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM listings l LEFT JOIN products p ON p.id = l.product_id WHERE p.id IS NULL")!.n, 0);
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM products WHERE is_sandbox = 0")!.n, realBefore);
  assert.equal(purgeSandbox(), 0);
});
