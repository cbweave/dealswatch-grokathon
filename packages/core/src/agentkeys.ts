/**
 * Keys for agents other than the browser apps.
 *
 * - Staff agents (ops API: /mcp, /ops/tools): OPS_TOKEN is Grok Bot. OPS_AGENT_KEYS adds named
 *   keys for other agents, each recorded as actor "agent:<name>", optionally read-only.
 * - Customer agents (customer API: /mcp, /agent/tools): personal keys a customer creates on their
 *   Account page. A key acts only for its owner. Only a SHA-256 hash is stored.
 */
import { all, get, run } from "./db.ts";
import type { Actor } from "./actor.ts";
import { hashToken, id, newToken, nowIso, timingSafeStringEqual } from "./util.ts";
import { opsToken } from "./env.ts";

// ------------------------------------------------------------------ staff agents

export type OpsCaller = { actor: Actor; readOnly: boolean; name: string };
export type OpsAgentKey = { name: string; token: string; readOnly: boolean };

const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const MIN_AGENT_TOKEN_LENGTH = 24;

/**
 * OPS_AGENT_KEYS="name=token,name2=token2:read". Names are lowercase letters, digits and dashes.
 * Entries with a bad name, a token shorter than 24 characters, or a duplicate name are skipped.
 */
export function parseOpsAgentKeys(raw = process.env.OPS_AGENT_KEYS ?? ""): { keys: OpsAgentKey[]; problems: string[] } {
  const keys: OpsAgentKey[] = [];
  const problems: string[] = [];
  for (const entry of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const eq = entry.indexOf("=");
    const name = eq > 0 ? entry.slice(0, eq).trim() : "";
    let token = eq > 0 ? entry.slice(eq + 1).trim() : "";
    let readOnly = false;
    if (token.endsWith(":read")) {
      readOnly = true;
      token = token.slice(0, -5);
    }
    if (!NAME.test(name)) problems.push(`"${name || entry.slice(0, 12)}": names use lowercase letters, digits and dashes`);
    else if (name === "grok-bot") problems.push(`"${name}": reserved; Grok Bot uses OPS_TOKEN`);
    else if (token.length < MIN_AGENT_TOKEN_LENGTH) problems.push(`"${name}": token must be at least ${MIN_AGENT_TOKEN_LENGTH} characters`);
    else if (keys.some((k) => k.name === name)) problems.push(`"${name}": listed twice`);
    else keys.push({ name, token, readOnly });
  }
  return { keys, problems };
}

/** Who is calling the ops tools, from the Bearer token. Null if the token isn't recognised. */
export function resolveOpsCaller(token: string): OpsCaller | null {
  if (!token) return null;
  if (timingSafeStringEqual(token, opsToken())) return { actor: "grok-bot", readOnly: false, name: "grok-bot" };
  let match: OpsCaller | null = null;
  // Compare against every key so timing doesn't reveal which names exist.
  for (const k of parseOpsAgentKeys().keys) if (timingSafeStringEqual(token, k.token)) match = { actor: `agent:${k.name}`, readOnly: k.readOnly, name: k.name };
  return match;
}

// ------------------------------------------------------------------ customer agents

export type ApiKeyScope = "read" | "write";
export type ApiKeyRow = { id: string; name: string; scope: ApiKeyScope; prefix: string; created_at: string; last_used_at: string | null };
export const MAX_API_KEYS_PER_USER = 5;

export class ApiKeyError extends Error {}

/** Creates a key and returns it once. Only its hash is stored. */
export function createApiKey(userId: string, name: string, scope: ApiKeyScope): ApiKeyRow & { key: string } {
  const label = name.trim().slice(0, 40);
  if (!label) throw new ApiKeyError("Give the key a name, like the agent that will use it.");
  if (scope !== "read" && scope !== "write") throw new ApiKeyError("Scope must be read or write.");
  const active = get<{ n: number }>("SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL", userId)!.n;
  if (active >= MAX_API_KEYS_PER_USER) throw new ApiKeyError(`You can have up to ${MAX_API_KEYS_PER_USER} active keys. Revoke one first.`);
  const key = `dwk_${newToken()}`;
  const row = { id: id("key"), name: label, scope, prefix: key.slice(0, 10), created_at: nowIso(), last_used_at: null };
  run(
    "INSERT INTO api_keys (id, user_id, name, scope, key_hash, prefix, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    row.id,
    userId,
    row.name,
    scope,
    hashToken(key),
    row.prefix,
    row.created_at,
  );
  return { ...row, key };
}

export function listApiKeys(userId: string): ApiKeyRow[] {
  return all<ApiKeyRow>(
    "SELECT id, name, scope, prefix, created_at, last_used_at FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
    userId,
  );
}

export function revokeApiKey(userId: string, keyId: string): boolean {
  return Number(run("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL", nowIso(), keyId, userId).changes) > 0;
}

/** The owner and scope of a customer key, or null if it's unknown or revoked. */
export function authenticateApiKey(key: string): { user_id: string; key_id: string; scope: ApiKeyScope; name: string } | null {
  if (!key.startsWith("dwk_") || key.length > 100) return null;
  const row = get<{ id: string; user_id: string; scope: ApiKeyScope; name: string; last_used_at: string | null }>(
    "SELECT id, user_id, scope, name, last_used_at FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
    hashToken(key),
  );
  if (!row) return null;
  // Record use at most once a minute.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", nowIso(), row.id);
  return { user_id: row.user_id, key_id: row.id, scope: row.scope, name: row.name };
}

// ------------------------------------------------------------------ rate limiting

const windows = new Map<string, number[]>();

/** Sliding-window limiter (in memory, per process). Returns seconds to wait, or 0 if allowed. */
export function rateLimit(bucket: string, max: number, windowMs: number, now = Date.now()): number {
  const hits = (windows.get(bucket) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    windows.set(bucket, hits);
    return Math.ceil((windowMs - (now - hits[0])) / 1000);
  }
  hits.push(now);
  windows.set(bucket, hits);
  return 0;
}
