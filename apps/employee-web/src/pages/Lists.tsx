import { useState } from "react";
import { Link } from "react-router-dom";
import { ago, money, pct, REC_LABEL } from "../api";
import { Actor, StatusPill, time, usePoll } from "../common";

export function WatchlistsPage() {
  const { data } = usePoll<any>("/watchlists", 10000);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Dynamic watchlists</h1>
          <p>Customer intentions Grok Bot is maintaining: its interpretation, and the products it's tracking for each one.</p>
        </div>
      </div>
      {!data ? (
        <div className="empty">Loading…</div>
      ) : data.items.length === 0 ? (
        <div className="panel empty">No watchlists yet.</div>
      ) : (
        data.items.map((w: any) => (
          <div key={w.watchlist_id} className="panel">
            <div className="row">
              <div style={{ flex: 1, minWidth: 260 }}>
                <div className="row" style={{ gap: 8 }}>
                  <StatusPill status={w.status} />
                  <span className="faint">{w.customer?.name} · created {ago(w.created_at)} · evaluated {ago(w.last_evaluated_at) || "never"}</span>
                </div>
                <h2 style={{ margin: "6px 0 2px" }}>{w.title}</h2>
                <div className="muted">“{w.prompt}”</div>
              </div>
              <button className="btn small" onClick={() => setOpen(open === w.watchlist_id ? null : w.watchlist_id)}>
                {open === w.watchlist_id ? "Hide" : "Details"}
              </button>
            </div>
            {w.spec && (
              <div className="row" style={{ gap: 6, marginTop: 10 }}>
                <span className="pill">{w.spec.category}</span>
                {w.spec.must.map((m: any, i: number) => (
                  <span key={i} className="pill info">{m.label ?? `${m.attr} ${m.op} ${JSON.stringify(m.value)}`}</span>
                ))}
                {w.spec.prefer.map((m: any, i: number) => (
                  <span key={`p${i}`} className="pill">{m.label ?? m.attr}</span>
                ))}
                <span className="pill warn">budget {w.spec.budget_cents ? money(w.spec.budget_cents) : "none"} (+{pct(w.spec.stretch_pct)})</span>
              </div>
            )}
            {open === w.watchlist_id && (
              <>
                <table className="table" style={{ marginTop: 10 }}>
                  <thead>
                    <tr><th>Candidate</th><th className="num">Price</th><th>Status</th><th>Rationale</th></tr>
                  </thead>
                  <tbody>
                    {w.candidates.map((c: any) => (
                      <tr key={c.product_id}>
                        <td><Link to={`/catalog/${c.product_id}`}>{c.name}</Link></td>
                        <td className="num">{money(c.price_cents)}</td>
                        <td>{c.status}</td>
                        <td className="faint">{c.rationale}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <pre className="code">{JSON.stringify(w.spec, null, 2)}</pre>
              </>
            )}
          </div>
        ))
      )}
    </div>
  );
}

function Reliability({ buckets }: { buckets: { range: number[]; n: number; predicted: number | null; observed: number | null }[] }) {
  const W = 320;
  const H = 240;
  const P = 36;
  const x = (v: number) => P + v * (W - P - 22);
  const y = (v: number) => H - P - v * (H - P - 12);
  const pts = buckets.filter((b) => b.n > 0 && b.predicted != null);
  const maxN = Math.max(1, ...pts.map((b) => b.n));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", maxWidth: 360 }} role="img" aria-label="Calibration: predicted vs observed sale rate">
      {[0, 0.25, 0.5, 0.75, 1].map((t) => (
        <g key={t}>
          <line x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} stroke="var(--border)" />
          <text x={P - 6} y={y(t) + 4} fontSize={10} textAnchor="end" fill="var(--text-3)">{Math.round(t * 100)}%</text>
          <text x={x(t)} y={H - P + 14} fontSize={10} textAnchor="middle" fill="var(--text-3)">{Math.round(t * 100)}%</text>
        </g>
      ))}
      <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="var(--text-3)" strokeDasharray="4 4" />
      <text x={x(0.62)} y={y(0.5)} fontSize={10} textAnchor="start" fill="var(--text-3)">perfectly calibrated</text>
      <polyline points={pts.map((b) => `${x(b.predicted!)},${y(b.observed!)}`).join(" ")} fill="none" stroke="var(--series-1)" strokeWidth={2} />
      {pts.map((b) => (
        <circle key={b.range[0]} cx={x(b.predicted!)} cy={y(b.observed!)} r={4 + 6 * Math.sqrt(b.n / maxN)} fill="var(--series-1)" stroke="var(--surface)" strokeWidth={2}>
          <title>{`Predicted ${pct(b.predicted)} · observed ${pct(b.observed)} · ${b.n} forecasts`}</title>
        </circle>
      ))}
      <text x={W / 2} y={H - 4} fontSize={11} textAnchor="middle" fill="var(--text-2)">Predicted chance of a sale in 30 days</text>
      <text x={10} y={H / 2} fontSize={11} textAnchor="middle" fill="var(--text-2)" transform={`rotate(-90 10 ${H / 2})`}>Observed</text>
    </svg>
  );
}

export function ForecastsPage() {
  const { data } = usePoll<any>("/forecasts", 15000);
  if (!data) return <div className="empty">Loading…</div>;
  const bt = data.backtest;
  const live = data.live_evaluation;
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Forecasts</h1>
          <p>Every forecast is stored with its inputs and scored against what prices actually did once its 30-day window passes.</p>
        </div>
      </div>
      <div className="two-col halves">
        <div className="panel">
          <h2>Model quality (backtest)</h2>
          <p className="faint">Replays the model at past dates using only the data available then. Lower Brier is better; skill above 0 beats always predicting the base rate.</p>
          <div className="kpis" style={{ marginTop: 10 }}>
            <div className="kpi"><div className="v">{bt.brier?.toFixed(3) ?? "—"}</div><div className="l">Brier score</div></div>
            <div className="kpi"><div className="v">{bt.skill != null ? `${Math.round(bt.skill * 100)}%` : "—"}</div><div className="l">Skill vs base rate</div></div>
            <div className="kpi"><div className="v">{bt.points}</div><div className="l">Replayed forecasts</div></div>
          </div>
          <p className="faint" style={{ marginTop: 8 }}>
            {bt.points === 0
              ? "No product has the 120+ days of history a replay needs yet. Real tracking builds this up over time; the sandbox market (SANDBOX_MARKET=on) provides simulated history to try it now."
              : "Computed on stored history. Sandbox history is simulated."}
          </p>
        </div>
        <div className="panel">
          <h2>Calibration</h2>
          <Reliability buckets={bt.calibration ?? []} />
          <table className="table" style={{ marginTop: 6 }}>
            <thead><tr><th>Predicted</th><th className="num">Forecasts</th><th className="num">Mean predicted</th><th className="num">Observed</th></tr></thead>
            <tbody>
              {(bt.calibration ?? []).map((b: any) => (
                <tr key={b.range[0]}>
                  <td>{pct(b.range[0])}–{pct(b.range[1])}</td>
                  <td className="num">{b.n}</td>
                  <td className="num">{pct(b.predicted)}</td>
                  <td className="num">{pct(b.observed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="panel">
        <h2>Live evaluation</h2>
        <p className="muted">
          {live.count === 0
            ? "No live forecasts have reached their 30-day evaluation window yet."
            : `${live.count} forecasts evaluated · mean Brier ${live.brier.toFixed(3)} · sale occurred in ${pct(live.sale_rate)}`}
        </p>
      </div>
      <div className="panel table-scroll">
        <h2>Recent forecasts</h2>
        <table className="table">
          <thead><tr><th>When</th><th>Product</th><th>By</th><th>Result</th><th className="num">Price</th><th className="num">P(sale 30 d)</th></tr></thead>
          <tbody>
            {data.recent.map((f: any) => (
              <tr key={f.id}>
                <td className="faint">{time(f.generated_at)}</td>
                <td><Link to={`/catalog/${f.product_id}`}>{f.name}</Link></td>
                <td><Actor actor={f.actor} />{f.event_id && <> <Link className="faint" to={`/workflows/${f.event_id}`}>event</Link></>}</td>
                <td>{f.status === "ok" ? `${REC_LABEL[f.recommendation] ?? f.recommendation} (${f.confidence})` : <span className="faint">Not enough history</span>}</td>
                <td className="num">{money(f.price_at_generation_cents)}</td>
                <td className="num">{pct(f.p_sale_30d)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const KIND: Record<string, string> = {
  target_reached: "Target reached",
  price_drop: "Price drop",
  historical_low: "Lowest price",
  new_match: "New match",
  better_alternative: "Better option",
  back_in_stock: "Back in stock",
  sale_predicted: "Sale likely soon",
};

export function NotificationsPage() {
  const { data } = usePoll<any>("/notifications", 5000);
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Customer notifications</h1>
          <p>Every alert Grok Bot decided to send, and why.</p>
        </div>
      </div>
      <div className="panel table-scroll">
        {!data ? (
          <div className="empty">Loading…</div>
        ) : data.items.length === 0 ? (
          <div className="empty">No notifications sent yet.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Sent</th><th>Customer</th><th>Kind</th><th>Message</th><th>By</th></tr></thead>
            <tbody>
              {data.items.map((n: any) => (
                <tr key={n.id}>
                  <td className="faint">{time(n.created_at)}</td>
                  <td>{n.customer_name}{n.read_at && <div className="faint">read</div>}</td>
                  <td><span className="pill">{KIND[n.kind] ?? n.kind}</span></td>
                  <td><strong>{n.title}</strong><div className="faint">{n.body}</div></td>
                  <td><Actor actor={n.actor} />{n.event_id && <div><Link className="faint" to={`/workflows/${n.event_id}`}>workflow</Link></div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function CustomersPage() {
  const { data } = usePoll<any>("/customers", 15000);
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Customers</h1><p>Everyone with a DealWatch account and what they've asked for.</p></div></div>
      <div className="panel table-scroll">
        {!data ? (
          <div className="empty">Loading…</div>
        ) : data.items.length === 0 ? (
          <div className="empty">No customers yet.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Joined</th><th className="num">Requests</th><th className="num">Watches</th><th className="num">Watchlists</th><th className="num">Alerts</th></tr></thead>
            <tbody>
              {data.items.map((u: any) => (
                <tr key={u.id}>
                  <td><strong>{u.name}</strong></td>
                  <td>{u.email}</td>
                  <td className="faint">{ago(u.created_at)}</td>
                  <td className="num">{u.requests}</td>
                  <td className="num">{u.watches}</td>
                  <td className="num">{u.watchlists}</td>
                  <td className="num">{u.notifications}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function RequestsPage() {
  const { data } = usePoll<any>("/requests", 4000);
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Customer requests</h1>
          <p>Pasted links, searches and purchasing intentions, each handled end to end by workflow 1.</p>
        </div>
      </div>
      <div className="panel table-scroll">
        {!data ? (
          <div className="empty">Loading…</div>
        ) : data.items.length === 0 ? (
          <div className="empty">No requests yet.</div>
        ) : (
          <table className="table">
            <thead><tr><th>Received</th><th>Customer</th><th>Kind</th><th>Input</th><th>Status</th><th>Result</th></tr></thead>
            <tbody>
              {data.items.map((r: any) => (
                <tr key={r.id}>
                  <td className="faint">{time(r.created_at)}</td>
                  <td>{r.customer_name ?? <span className="faint">guest</span>}</td>
                  <td><span className="pill">{{ url: "Link", search: "Search", intent: "Watchlist" }[r.kind as string] ?? r.kind}</span></td>
                  <td style={{ maxWidth: 320, wordBreak: "break-word" }}>{r.input}</td>
                  <td>
                    <StatusPill status={r.status} />
                    {r.event_id && <div><Link className="faint" to={`/workflows/${r.event_id}`}>workflow</Link></div>}
                  </td>
                  <td className="faint" style={{ maxWidth: 360 }}>{r.result?.headline}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
