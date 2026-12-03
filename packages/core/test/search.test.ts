import { test, before } from "node:test";
import assert from "node:assert/strict";
import { resetDbForTests, seedSandbox, searchCatalogLocal, bestOffer } from "../src/index.ts";

before(() => {
  process.env.SHOPIFY = "off";
  process.env.STEAM = "off";
  process.env.JSONLD_FETCH = "off";
  process.env.CHEAPSHARK = "off";
  resetDbForTests(":memory:");
  seedSandbox(Date.parse("2026-11-30T12:00:00Z"));
});

function found(query: string, extra: { category?: string; max_price_cents?: number; limit?: number } = {}) {
  return searchCatalogLocal({ query, limit: 50, ...extra });
}

test("misspelled brands and product names match the intended catalog products", () => {
  for (const p of found("logitek")) assert.equal(p.brand, "Logitech");
  assert.ok(found("logitek").some((p) => /G305/i.test(p.name)));
  for (const p of found("keychrn")) assert.equal(p.brand, "Keychron");
  for (const p of found("wootng")) assert.equal(p.brand, "Wooting");
  for (const p of found("superlite")) assert.match(p.name, /Superlight/i);
  for (const p of found("deathader")) assert.match(p.name, /DeathAdder/i);
  for (const p of found("vper")) assert.match(p.name, /Viper/i);
  const phones = found("headphons");
  assert.ok(phones.length >= 3);
  assert.ok(phones.every((p) => p.category === "headphones"));
  for (const p of found("keybord")) assert.equal(p.category, "keyboard");
});

test("partial words match longer catalog names", () => {
  for (const p of found("superli")) assert.match(p.name, /Superlight/i);
  assert.ok(found("atlant").some((p) => /Atlantis/i.test(p.name)));
  assert.ok(found("gloriou").every((p) => p.brand === "Glorious"));
  assert.ok(found("1000xm").some((p) => /1000XM5/i.test(p.name)));
  assert.ok(found("WH1000XM5").some((p) => /1000XM5/i.test(p.name)));
  assert.ok(found("60he").some((p) => /60HE/i.test(p.name)));
});

test("search is case-insensitive", () => {
  const upper = found("KEYCHRON").map((p) => p.id);
  const mixed = found("KeYcHrOn").map((p) => p.id);
  const lower = found("keychron").map((p) => p.id);
  assert.deepEqual(upper, lower);
  assert.deepEqual(mixed, lower);
  assert.ok(lower.length >= 2);
});

test("exact matches rank above approximate matches", () => {
  const air = found("air").map((p) => p.name);
  const mac = air.findIndex((n) => /MacBook Air/i.test(n));
  const pods = air.findIndex((n) => /AirPods/i.test(n));
  assert.ok(mac >= 0 && pods >= 0);
  assert.ok(mac < pods, `MacBook Air (exact word) should rank ahead of AirPods, got ${air.join(" | ")}`);

  const spelled = found("Logitech G305 Lightspeed");
  assert.match(spelled[0].name, /G305 Lightspeed/);
  const typo = found("Logitek G305 Lightspeed");
  assert.match(typo[0].name, /G305 Lightspeed/);
  assert.ok(typo.every((p) => /G305/i.test(p.name)));
});

test("unrelated products and near-miss model numbers stay out", () => {
  assert.equal(found("zzzzqqqq").length, 0);
  assert.equal(found("bananaphone").length, 0);
  for (const p of found("razer viper")) assert.match(p.name, /Viper/i);
  assert.ok(!found("razer viper").some((p) => /DeathAdder|Huntsman/i.test(p.name)));
  for (const p of found("5070")) assert.match(p.name, /5070/);
  assert.ok(!found("5070").some((p) => /5060|9060|4060/.test(p.name)));
  for (const p of found("5060")) assert.match(p.name, /5060/);
  assert.ok(found("mouse").every((p) => p.category === "mouse"));
  assert.ok(found("mouse").length >= 5);
});

test("category and price filters still apply", () => {
  const keyboards = found("keychrn", { category: "keyboard" });
  assert.ok(keyboards.length >= 2);
  assert.ok(keyboards.every((p) => p.category === "keyboard" && p.brand === "Keychron"));
  assert.equal(found("logitek", { category: "keyboard" }).length, 0);

  const browse = searchCatalogLocal({ category: "keyboard", limit: 100 });
  assert.ok(browse.length >= 7);
  assert.ok(browse.every((p) => p.category === "keyboard"));

  const logitech = found("logitech");
  const prices = logitech.map((p) => bestOffer(p.id)?.current_price_cents).filter((n): n is number => n != null);
  assert.ok(prices.length >= 2);
  const cap = Math.min(...prices);
  const capped = found("logitech", { max_price_cents: cap });
  assert.ok(capped.length >= 1);
  assert.ok(capped.every((p) => bestOffer(p.id)!.current_price_cents! <= cap));
  if (prices.some((n) => n > cap)) assert.ok(capped.length < logitech.length);
});
