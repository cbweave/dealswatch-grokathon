import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Actor, EVENT_LABEL, time } from "../common";

type Op = { id: number; created_at: string; actor: string | null; tool: string; ok: boolean; summary: string; error: string | null; event_id: string | null; event_type: string | null };

/** Collapses runs of the same successful call in the same workflow ("run_forecast ×12"). */
export function groupOps<T extends Op>(items: T[]): (T & { times: number })[] {
  const out: (T & { times: number })[] = [];
  for (const o of items) {
    const prev = out[out.length - 1];
    if (prev && o.ok && prev.ok && prev.tool === o.tool && prev.actor === o.actor && prev.event_id === o.event_id) prev.times++;
    else out.push({ ...o, times: 1 });
  }
  return out;
}

export function FeedList({ items }: { items: Op[] }) {
  if (!items.length) return <div className="empty">No activity yet.</div>;
  return (
    <ul className="feed">
      {groupOps(items).map((o) => (
        <li key={o.id}>
          <span className="t">{time(o.created_at)}</span>
          <span className="actor-col">
            <Actor actor={o.actor} />
          </span>
          <span style={{ minWidth: 0 }}>
            <span className={`tool${o.ok ? "" : " fail"}`}>{o.tool}</span>
            {o.times > 1 && <span className="times">×{o.times}</span>}{" "}
            <span className={o.ok ? "what" : "error"}>{o.ok ? o.summary : o.error}</span>
            {o.event_id && (
              <>
                {" "}
                <Link to={`/workflows/${o.event_id}`} className="ctx">
                  · {EVENT_LABEL[o.event_type ?? ""] ?? o.event_type}
                </Link>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

const ACTORS: [string, string][] = [
  ["", "Everyone"],
  ["grok-bot", "Grok Bot"],
  ["inprocess", "Stand-in"],
  ["agent:", "Other agents"],
  ["monitor", "Monitor"],
  ["system", "System"],
  ["supervisor", "Supervisor"],
];

export function Activity() {
  const [items, setItems] = useState<Op[]>([]);
  const [actor, setActor] = useState("");
  const last = useRef(0);
  useEffect(() => {
    let stop = false;
    const load = async () => {
      const r = await api(`/feed?after=${last.current}&limit=200`);
      if (stop || !r.items.length) return;
      last.current = Math.max(last.current, ...r.items.map((i: Op) => i.id));
      setItems((prev) => [...r.items, ...prev].slice(0, 500));
    };
    load();
    const t = setInterval(load, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);
  const shown = actor ? items.filter((i) => (actor === "agent:" ? i.actor?.startsWith("agent:") : i.actor === actor)) : items;
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Live activity</h1>
          <p>Every business operation as it happens: who did it, with which tool, for which workflow. Updates every 2 seconds.</p>
        </div>
      </div>
      <div className="filters">
        <div className="seg" role="tablist" aria-label="Filter by actor">
          {ACTORS.map(([a, label]) => (
            <button key={a} role="tab" aria-selected={actor === a} className={actor === a ? "on" : ""} onClick={() => setActor(a)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <section className="panel">
        <FeedList items={shown} />
      </section>
    </div>
  );
}
