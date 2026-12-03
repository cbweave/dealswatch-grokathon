import { AsyncLocalStorage } from "node:async_hooks";

/** Who did something. Other staff agents are "agent:<name>" (see OPS_AGENT_KEYS). */
export type Actor = "grok-bot" | "inprocess" | "monitor" | "system" | `agent:${string}`;

type Frame = { actor: Actor; eventId: string | null };

const storage = new AsyncLocalStorage<Frame>();

export function currentActor(): Actor {
  return storage.getStore()?.actor ?? "system";
}

export function currentEventId(): string | null {
  return storage.getStore()?.eventId ?? null;
}

export function runAs<T>(actor: Actor, eventId: string | null, fn: () => T): T {
  return storage.run({ actor, eventId }, fn);
}
