import { test, before } from "node:test";
import assert from "node:assert/strict";
import {
  resetDbForTests,
  seedSandbox,
  run,
  get,
  id,
  nowIso,
  hashPassword,
  parseOpsAgentKeys,
  resolveOpsCaller,
  createApiKey,
  authenticateApiKey,
  listApiKeys,
  revokeApiKey,
  ApiKeyError,
  MAX_API_KEYS_PER_USER,
  rateLimit,
  callTool,
  toolSchemas,
  ToolError,
} from "../src/index.ts";

before(() => {
  process.env.SHOPIFY = "off";
  process.env.STEAM = "off";
  process.env.JSONLD_FETCH = "off";
  process.env.CHEAPSHARK = "off";
  resetDbForTests(":memory:");
  seedSandbox(Date.parse("2026-11-30T12:00:00Z"));
});

function user(): string {
  const uid = id("usr");
  run("INSERT INTO users (id, email, name, password_hash, prefs, created_at) VALUES (?, ?, ?, ?, '{}', ?)", uid, `${uid}@example.com`, "T", hashPassword("password1"), nowIso());
  return uid;
}

test("staff agent keys: parsed, validated, and resolved to their own actor", () => {
  const good = "a".repeat(24);
  const { keys, problems } = parseOpsAgentKeys(`analyst=${good}:read, helper=${"b".repeat(30)}, Bad Name=${good}, short=abc, grok-bot=${good}, helper=${"c".repeat(30)}`);
  assert.deepEqual(keys.map((k) => [k.name, k.readOnly]), [["analyst", true], ["helper", false]]);
  assert.equal(problems.length, 4);

  process.env.OPS_TOKEN = "t".repeat(32);
  process.env.OPS_AGENT_KEYS = `analyst=${good}:read`;
  assert.deepEqual(resolveOpsCaller("t".repeat(32)), { actor: "grok-bot", readOnly: false, name: "grok-bot" });
  assert.deepEqual(resolveOpsCaller(good), { actor: "agent:analyst", readOnly: true, name: "analyst" });
  assert.equal(resolveOpsCaller("wrong-token-wrong-token-1"), null);
  assert.equal(resolveOpsCaller(""), null);
  delete process.env.OPS_AGENT_KEYS;
  delete process.env.OPS_TOKEN;
});

test("read-only callers only see and run tools that change nothing", async () => {
  const names = toolSchemas({ readOnly: true }).map((t) => t.name).sort();
  assert.deepEqual(names, ["evaluate_candidates", "find_affected", "get_product", "list_categories", "search_catalog"]);
  const ro = { actor: "agent:analyst" as const, readOnly: true };
  const found = (await callTool("search_catalog", { query: "Sony" }, ro)) as { results?: unknown[] } | unknown[];
  assert.ok(found && typeof found === "object", "read-only search works");
  await assert.rejects(callTool("search_catalog", { query: "Sony", include_external: true }, ro), ToolError);
  await assert.rejects(callTool("send_notification", { user_id: "x", kind: "price_drop", title: "t", body: "b" }, ro), /read-only/);
  const op = get<{ actor: string; ok: number }>("SELECT actor, ok FROM operations WHERE tool = 'send_notification' ORDER BY id DESC LIMIT 1");
  assert.deepEqual({ ...op }, { actor: "agent:analyst", ok: 0 });
});

test("customer keys: shown once, stored hashed, scoped to the owner, revocable", () => {
  const a = user();
  const b = user();
  const k = createApiKey(a, "My Grok Bot", "write");
  assert.match(k.key, /^dwk_[A-Za-z0-9_-]{40,}$/);
  const stored = get<{ key_hash: string }>("SELECT key_hash FROM api_keys WHERE id = ?", k.id)!;
  assert.notEqual(stored.key_hash, k.key);
  assert.ok(!JSON.stringify(listApiKeys(a)).includes(k.key));

  assert.deepEqual(authenticateApiKey(k.key), { user_id: a, key_id: k.id, scope: "write", name: "My Grok Bot" });
  assert.equal(authenticateApiKey(k.key + "x"), null);
  assert.equal(authenticateApiKey("not-a-key"), null);

  assert.equal(revokeApiKey(b, k.id), false, "another customer can't revoke it");
  assert.equal(revokeApiKey(a, k.id), true);
  assert.equal(authenticateApiKey(k.key), null);

  assert.throws(() => createApiKey(a, "  ", "read"), ApiKeyError);
  assert.throws(() => createApiKey(a, "x", "admin" as never), ApiKeyError);
  for (let i = 0; i < MAX_API_KEYS_PER_USER; i++) createApiKey(a, `k${i}`, "read");
  assert.throws(() => createApiKey(a, "one too many", "read"), /up to/);
});

test("rate limiter allows the limit, then says how long to wait", () => {
  const t = 1_000_000;
  for (let i = 0; i < 3; i++) assert.equal(rateLimit("test-bucket", 3, 60_000, t + i), 0);
  assert.ok(rateLimit("test-bucket", 3, 60_000, t + 10) > 0);
  assert.equal(rateLimit("test-bucket", 3, 60_000, t + 60_001), 0);
});
