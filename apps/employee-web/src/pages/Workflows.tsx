import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { Actor, duration, EVENT_LABEL, StatusPill, time, usePoll } from "../common";
import { groupOps } from "./Activity";

export function Workflows() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const workflow = params.get("workflow") ?? "";
  const { data } = usePoll<any>(`/events?status=${status}&workflow=${workflow}`, 3000);
  const nav = useNavigate();
  const set = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p);
  };
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Workflows</h1>
          <p>Each business event starts a workflow: delivered by webhook, worked by Grok Bot with DealWatch's tools, and closed with a summary.</p>
        </div>
      </div>
      <div className="filters">
        <div className="seg" role="tablist" aria-label="Workflow">
          {[["", "All"], ["onboarding", "1 · Onboarding & discovery"], ["market", "2 · Market monitoring"]].map(([w, label]) => (
            <button key={w} className={workflow === w ? "on" : ""} onClick={() => set("workflow", w)}>{label}</button>
          ))}
        </div>
        <select className="input" style={{ width: "auto", minHeight: 34 }} value={status} onChange={(e) => set("status", e.target.value)} aria-label="Status">
          {[["", "Any status"], ["pending", "Waiting"], ["dispatched", "Dispatched"], ["running", "Running"], ["completed", "Completed"], ["failed", "Failed"]].map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
      </div>
      <div className="panel table-scroll">
        {!data ? (
          <div className="empty">Loading…</div>
        ) : data.items.length === 0 ? (
          <div className="empty">No workflows match.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Event</th>
                <th>Status</th>
                <th>Run by</th>
                <th className="num">Steps</th>
                <th>Received</th>
                <th>Took</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((e: any) => (
                <tr key={e.id} className="clickable" onClick={() => nav(`/workflows/${e.id}`)}>
                  <td>
                    <strong>{EVENT_LABEL[e.type] ?? e.type}</strong>
                    <div className="faint">{e.source}</div>
                  </td>
                  <td><StatusPill status={e.status} />{e.attempts > 1 && <div className="faint">attempt {e.attempts}</div>}</td>
                  <td><Actor actor={e.executor} /></td>
                  <td className="num">{e.steps}</td>
                  <td className="faint">{time(e.created_at)}</td>
                  <td className="faint">{duration(e.created_at, e.completed_at)}</td>
                  <td style={{ maxWidth: 440 }} className="muted">{e.summary ?? <span className="error">{e.error}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function WorkflowDetail() {
  const { id } = useParams();
  const { data, reload } = usePoll<any>(`/events/${id}`, 3000);
  const [showPlaybook, setShowPlaybook] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  if (!data) return <div className="empty">Loading…</div>;
  const { event: e, operations, notifications, playbook } = data;
  return (
    <div className="stack">
      <Link to="/workflows" className="faint">← Workflows</Link>
      <div className="panel">
        <div className="row">
          <div style={{ flex: 1 }}>
            <div className="eyebrow">{e.workflow === "onboarding" ? "Workflow 1 · Onboarding & discovery" : e.workflow === "market" ? "Workflow 2 · Market monitoring" : "Recorded event"}</div>
            <h1 style={{ margin: "0 0 8px" }}>{EVENT_LABEL[e.type] ?? e.type}</h1>
            <div className="row" style={{ gap: 8 }}>
              <StatusPill status={e.status} />
              <Actor actor={e.executor} />
              <span className="faint">
                received {time(e.created_at)} · dispatched {time(e.dispatched_at)} · finished {time(e.completed_at)}
              </span>
            </div>
          </div>
          {["failed", "dispatched", "running"].includes(e.status) && (
            <button
              className="btn"
              onClick={async () => {
                await api(`/events/${e.id}/retry`, { body: {} });
                reload();
              }}
            >
              Re-run workflow
            </button>
          )}
        </div>
        {e.summary && <p style={{ marginTop: 14, fontSize: 15 }}>{e.summary}</p>}
        {e.error && <div className="notice bad" style={{ marginTop: 8 }}>{e.error}</div>}
        <details style={{ marginTop: 8 }}>
          <summary className="faint clickable">Event payload</summary>
          <pre className="code">{JSON.stringify(e.payload, null, 2)}</pre>
        </details>
      </div>
      <div className="two-col">
        <div className="panel">
          <div className="panel-head"><h2>What was done</h2><span className="faint">{operations.length} tool call{operations.length === 1 ? "" : "s"}</span></div>
          {operations.length === 0 ? (
            <div className="empty">No operations yet{e.status === "dispatched" ? ". Waiting for Grok Bot to pick it up" : ""}.</div>
          ) : (
            <ul className="timeline">
              {groupOps(operations as any[]).map((o: any) => (
                <li key={o.id} className={o.ok ? "" : "fail"}>
                  <div className="row" style={{ gap: 8 }}>
                    <span className="tool">{o.tool}{o.times > 1 && <span className="faint"> ×{o.times}</span>}</span>
                    <Actor actor={o.actor} />
                    <span className="faint">{time(o.created_at)}{o.times === 1 && ` · ${o.duration_ms ?? 0} ms`}</span>
                    {o.times === 1 && (
                      <button className="link-btn" onClick={() => setOpen(open === o.id ? null : o.id)} style={{ fontSize: 12 }}>
                        {open === o.id ? "hide input" : "input"}
                      </button>
                    )}
                  </div>
                  <div className={o.ok ? "sum" : "error"}>{o.ok ? o.summary : o.error}</div>
                  {open === o.id && <pre className="code">{JSON.stringify(o.input, null, 2)}</pre>}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="stack">
          <div className="panel">
            <h3>Customers notified</h3>
            {notifications.length === 0 ? (
              <p className="faint">None</p>
            ) : (
              notifications.map((n: any) => (
                <p key={n.id} style={{ fontSize: 14 }}>
                  {n.title} <span className="faint">({n.kind})</span>
                </p>
              ))
            )}
          </div>
          <div className="panel">
            <h3>Playbook</h3>
            <p className="faint">The procedure Grok Bot received with get_event.</p>
            <button className="link-btn" onClick={() => setShowPlaybook(!showPlaybook)}>{showPlaybook ? "Hide" : "Show"} playbook</button>
            {showPlaybook && <pre className="code">{playbook}</pre>}
          </div>
        </div>
      </div>
    </div>
  );
}
