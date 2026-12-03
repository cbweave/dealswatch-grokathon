import { useState } from "react";
import { Link } from "react-router-dom";
import { ago, api } from "../api";
import { usePoll } from "../common";
import { FeedList } from "./Activity";

function Metric({ v, l, to, s, bad }: { v: number; l: string; to?: string; s?: string; bad?: boolean }) {
  const body = (
    <>
      <div className="l">{l}</div>
      <div className={`v${bad && v > 0 ? " bad" : ""}`}>{v.toLocaleString()}</div>
      {s && <div className="s">{s}</div>}
    </>
  );
  return to ? <Link to={to} className="metric">{body}</Link> : <div className="metric">{body}</div>;
}

export function Overview() {
  const { data, reload } = usePoll<any>("/overview", 5000);
  const feed = usePoll<any>("/feed?limit=40", 3000);
  const [running, setRunning] = useState(false);
  if (!data) return <div className="empty">Loading…</div>;
  const { executor, kpis, queue, integrations, monitor, providers } = data;
  const live = executor.mode === "webhook";
  return (
    <div className="stack-lg">
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p>What DealWatch's operator is doing, and the state of the business.</p>
        </div>
        <div className="spacer" />
        <button
          className="btn"
          disabled={running}
          onClick={async () => {
            setRunning(true);
            try {
              await api("/monitor/run", { body: {} });
            } finally {
              setRunning(false);
              reload();
            }
          }}
        >
          {running ? "Checking prices…" : "Check prices now"}
        </button>
      </div>

      <div className={`banner${live ? "" : " warn"}`}>
        <span className={`dot ${live ? "good" : "warn"}`} />
        <div style={{ flex: 1 }}>
          <strong>{executor.label}</strong>
          <p>
            {live
              ? `Business events go to Grok Bot routines by webhook (up to ${executor.max_runs_per_hour} runs an hour per routine), and Grok Bot completes them with DealWatch's tools.`
              : "Grok Bot routines aren't configured, so a stand-in runs the same playbooks with the same tools, using keyword rules for interpretation."}
          </p>
        </div>
        {!live && <Link to="/setup" className="btn small">Connect Grok Bot</Link>}
      </div>

      <section>
        <div className="panel-head"><h2>Operations, last 24 hours</h2></div>
        <div className="metrics">
          <Metric v={queue.pending} l="Waiting" to="/workflows?status=pending" />
          <Metric v={queue.in_progress} l="In progress" to="/workflows?status=running" />
          <Metric v={queue.failed_24h} l="Failed workflows" to="/workflows?status=failed" bad />
          <Metric v={kpis.requests_24h} l="Customer requests" to="/requests" />
          <Metric v={kpis.notifications_24h} l="Alerts sent" to="/notifications" />
          <Metric v={kpis.operations_24h} l="Tool calls" to="/activity" s={kpis.failed_ops_24h ? `${kpis.failed_ops_24h} failed` : undefined} />
        </div>
      </section>

      <section>
        <div className="panel-head"><h2>Business</h2></div>
        <div className="metrics">
          <Metric v={kpis.customers} l="Customers" to="/customers" />
          <Metric v={kpis.watchlists} l="Active watchlists" to="/watchlists" />
          <Metric v={kpis.watches} l="Tracked products" />
          <Metric v={kpis.products} l="Products" to="/catalog" />
          <Metric v={kpis.listings} l="Retailer listings" />
          <Metric v={kpis.observations} l="Price observations" s={kpis.synthetic_observations ? `${kpis.synthetic_observations.toLocaleString()} simulated` : undefined} />
        </div>
      </section>

      <div className="two-col wide-side">
        <section className="panel">
          <div className="panel-head">
            <h2>Live activity</h2>
            <div className="spacer" />
            <Link to="/activity">All activity</Link>
          </div>
          {feed.data && <FeedList items={feed.data.items} />}
        </section>
        <div className="stack">
          <section className="panel">
            <div className="panel-head"><h2>Data sources</h2></div>
            {integrations.length === 0 && <p className="faint">No checks yet.</p>}
            <ul className="feed">
              {integrations.map((i: any) => (
                <li key={i.name} style={{ gridTemplateColumns: "14px minmax(0, 1fr) auto" }}>
                  <span className={`dot ${i.ok ? "good" : "bad"}`} />
                  <span>
                    <strong style={{ fontWeight: 500 }}>{i.name}</strong>
                    <div className="faint">{i.ok ? i.detail : i.last_error}</div>
                  </span>
                  <span className="faint">{ago(i.checked_at)}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>Market monitor</h2></div>
            <p className="muted" style={{ marginBottom: 6 }}>
              {monitor.interval_sec > 0 ? `Checks prices every ${Math.round(monitor.interval_sec / 60)} min` : "Automatic checks are off (MONITOR_INTERVAL_SEC=0)"}
              {monitor.sim_speed !== 1 ? `; sandbox time runs ${monitor.sim_speed}× faster` : ""}.
            </p>
            {monitor.last_run ? (
              <p className="faint">
                Last run {ago(monitor.last_run.at)}: {monitor.last_run.polled} checked, {monitor.last_run.changed} changed, {monitor.last_run.emitted} events, {monitor.last_run.discovered} new products.
              </p>
            ) : (
              <p className="faint">No run yet.</p>
            )}
            <div className="label" style={{ marginTop: 12 }}>Providers</div>
            {providers.map((p: any) => (
              <div key={p.key} className="row" style={{ gap: 8, padding: "3px 0" }}>
                <span className={`dot ${p.enabled ? "good" : ""}`} />
                <span className={p.enabled ? "" : "faint"}>{p.label}</span>
              </div>
            ))}
          </section>
        </div>
      </div>
    </div>
  );
}
