/**
 * Business events and webhooks.
 *
 *   producer (customer-api, monitor)
 *     --signed internal webhook-->  ops ingress /hooks/events  (stores the event: outbox)
 *     --dispatcher-->               Grok Bot routine webhook   (Bearer key; one routine per workflow)
 *     Grok Bot --MCP tools-->       ops /mcp  (get_event ... complete_event)
 */
import { createHmac } from "node:crypto";
import { all, get, run } from "./db.ts";
import type { BusinessEvent, EventType, Workflow } from "./types.ts";
import { addDays, id, nowIso, timingSafeStringEqual } from "./util.ts";

export const WORKFLOW_OF: Record<EventType, Workflow> = {
  "request.submitted": "onboarding",
  "watchlist.requirements_changed": "onboarding",
  "price.changed": "market",
  "stock.changed": "market",
  "product.discovered": "market",
};

export type EventEnvelope = {
  id?: string;
  type: EventType;
  payload: Record<string, unknown>;
  source: string;
  dedupe_key?: string | null;
  occurred_at?: string;
};

export function webhookSecret(): string {
  return process.env.WEBHOOK_SECRET || "dev-webhook-secret";
}

export function internalHooksUrl(): string {
  return (process.env.INTERNAL_HOOKS_URL || `http://127.0.0.1:${process.env.EMPLOYEE_API_PORT || 4002}/hooks/events`).replace(/\/$/, "");
}

export function sign(body: string, ts = Math.floor(Date.now() / 1000), secret = webhookSecret()): string {
  const mac = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  return `t=${ts},v1=${mac}`;
}

export function verifySignature(body: string, header: string | null | undefined, secret = webhookSecret(), toleranceSec = 300): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const ts = Number(parts.t);
  if (!ts || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  return timingSafeStringEqual(expected, parts.v1);
}

/** Producer side: deliver a business event to the ops ingress as a signed webhook. */
export async function emitEvent(envelope: EventEnvelope): Promise<{ id: string; status: string }> {
  const body = JSON.stringify({ ...envelope, id: envelope.id ?? id("evt"), occurred_at: envelope.occurred_at ?? nowIso() });
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(internalHooksUrl(), {
        method: "POST",
        headers: { "content-type": "application/json", "x-dealwatch-signature": sign(body) },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return (await res.json()) as { id: string; status: string };
      lastErr = new Error(`ingress responded ${res.status}: ${await res.text()}`);
      if (res.status < 500) break;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/** Ingress side: store an event (idempotent on id and dedupe_key). */
export function acceptEvent(env: EventEnvelope & { id: string }): { id: string; status: string; duplicate: boolean } {
  const existing =
    get<{ id: string; status: string }>("SELECT id, status FROM events WHERE id = ?", env.id) ??
    (env.dedupe_key ? get<{ id: string; status: string }>("SELECT id, status FROM events WHERE dedupe_key = ?", env.dedupe_key) : undefined);
  if (existing) return { ...existing, duplicate: true };
  const workflow = WORKFLOW_OF[env.type];
  if (!workflow) throw new Error(`Unknown event type ${env.type}`);
  const now = nowIso();
  run(
    `INSERT INTO events (id, type, workflow, payload, source, dedupe_key, status, attempts, next_attempt_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    env.id,
    env.type,
    workflow,
    JSON.stringify(env.payload ?? {}),
    env.source,
    env.dedupe_key ?? null,
    "pending",
    now,
    env.occurred_at ?? now,
  );
  if (env.type === "request.submitted" && typeof env.payload.request_id === "string") {
    run("UPDATE requests SET event_id = ? WHERE id = ?", env.id, env.payload.request_id);
  }
  return { id: env.id, status: "pending", duplicate: false };
}

type EventRow = Omit<BusinessEvent, "payload"> & { payload: string; next_attempt_at: string | null; dedupe_key: string | null };

export function mapEvent(r: EventRow): BusinessEvent {
  return { ...r, payload: JSON.parse(r.payload) };
}

export function getEvent(eventId: string): BusinessEvent | null {
  const r = get<EventRow>("SELECT * FROM events WHERE id = ?", eventId);
  return r ? mapEvent(r) : null;
}

export function markEvent(
  eventId: string,
  patch: Partial<{ status: string; executor: string; summary: string; error: string | null; attempts: number; next_attempt_at: string | null; dispatched_at: string; started_at: string; completed_at: string }>,
): void {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  run(`UPDATE events SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, ...keys.map((k) => (patch as Record<string, string | number | null>)[k]), eventId);
}

export function dueEvents(limit = 10): BusinessEvent[] {
  return all<EventRow>(
    "SELECT * FROM events WHERE status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY workflow = 'onboarding' DESC, created_at LIMIT ?",
    nowIso(),
    limit,
  ).map(mapEvent);
}

export function stalledEvents(minutes: number): BusinessEvent[] {
  const cutoff = new Date(Date.now() - minutes * 60_000).toISOString();
  return all<EventRow>(
    "SELECT * FROM events WHERE status IN ('dispatched','running') AND COALESCE(started_at, dispatched_at) <= ?",
    cutoff,
  ).map(mapEvent);
}

export function backoffIso(attempts: number): string {
  const minutes = [0.5, 2, 10, 30, 60][Math.min(attempts, 4)];
  return addDays(nowIso(), minutes / 1440);
}

export function dispatchesInLastHour(workflow: Workflow): number {
  const since = new Date(Date.now() - 3600_000).toISOString();
  return get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM events WHERE workflow = ? AND executor = 'grok-bot' AND dispatched_at >= ?",
    workflow,
    since,
  )!.n;
}
