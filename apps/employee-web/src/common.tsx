import { useEffect, useRef, useState } from "react";
import { api } from "./api";

export function usePoll<T>(path: string, ms = 5000): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tick = useRef(0);
  const load = () => {
    const my = ++tick.current;
    api<T>(path)
      .then((d) => {
        if (my === tick.current) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => setError(e.message));
  };
  useEffect(() => {
    load();
    if (!ms) return;
    const t = setInterval(load, ms);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ms]);
  return { data, error, reload: load };
}

export const ACTOR_LABEL: Record<string, string> = {
  "grok-bot": "Grok Bot",
  inprocess: "Stand-in",
  monitor: "Monitor",
  system: "System",
  supervisor: "Supervisor",
};

export function Actor({ actor }: { actor: string | null }) {
  if (!actor) return <span className="faint">—</span>;
  // Other staff agents (OPS_AGENT_KEYS) are recorded as "agent:<name>".
  if (actor.startsWith("agent:")) return <span className="actor agent" title="Agent with its own ops key">Agent · {actor.slice(6)}</span>;
  return <span className={`actor ${actor}`}>{ACTOR_LABEL[actor] ?? actor}</span>;
}

export function StatusPill({ status }: { status: string }) {
  const cls: Record<string, string> = { completed: "good", failed: "bad", pending: "", dispatched: "info", running: "info", skipped: "", working: "info", queued: "" };
  return <span className={`pill ${cls[status] ?? ""}`}>{status}</span>;
}

export function time(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function duration(a: string | null, b: string | null): string {
  if (!a || !b) return "—";
  const s = (Date.parse(b) - Date.parse(a)) / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.round(s / 60)} min`;
}

export const EVENT_LABEL: Record<string, string> = {
  "request.submitted": "Customer request",
  "watchlist.requirements_changed": "Requirements changed",
  "price.changed": "Price change",
  "stock.changed": "Stock change",
  "product.discovered": "New product",
};
