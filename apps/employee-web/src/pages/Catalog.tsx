import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ago, money, pct, REC_LABEL } from "../api";
import { Actor, time, usePoll } from "../common";

export function Catalog() {
  const { data } = usePoll<any>("/products", 15000);
  const [q, setQ] = useState("");
  const nav = useNavigate();
  const items = (data?.items ?? []).filter((p: any) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.category.includes(q.toLowerCase()));
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Catalog</h1>
          <p>{data ? `${data.items.length.toLocaleString()} products` : ""} from every connected retailer, and who added each one.</p>
        </div>
        <div className="spacer" />
        <input className="input" style={{ maxWidth: 280 }} placeholder="Filter products" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="panel table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Category</th>
              <th className="num">Best price</th>
              <th>Forecast</th>
              <th className="num">Watchers</th>
              <th className="num">Watchlists</th>
              <th>Source</th>
              <th>Added by</th>
            </tr>
          </thead>
          <tbody>
            {items.map((p: any) => (
              <tr key={p.product_id} className="clickable" onClick={() => nav(`/catalog/${p.product_id}`)}>
                <td><strong>{p.name}</strong>{p.variant && <div className="faint">{p.variant}</div>}</td>
                <td>{p.category}</td>
                <td className="num">{money(p.best_price_cents)}</td>
                <td>{p.forecast && p.forecast.recommendation !== "no_forecast" ? `${REC_LABEL[p.forecast.recommendation]}${p.forecast.p_sale_30d != null ? ` · ${pct(p.forecast.p_sale_30d)} sale in 30 d` : ""}` : <span className="faint">Building history</span>}</td>
                <td className="num">{p.watchers}</td>
                <td className="num">{p.watchlists}</td>
                <td>{p.source}{p.sandbox_data && <span className="dev-tag" style={{ marginLeft: 6 }}>sandbox</span>}</td>
                <td><Actor actor={p.created_by} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ProductDetail() {
  const { id } = useParams();
  const { data } = usePoll<any>(`/products/${id}`, 0);
  if (!data) return <div className="empty">Loading…</div>;
  const { product: p, listings, forecasts, backtest } = data;
  return (
    <div className="stack">
      <Link to="/catalog" className="faint">← Catalog</Link>
      <div className="panel">
        <div className="eyebrow mono">{p.category} · {p.identity_key}</div>
        <h1>{p.name}</h1>
        {p.variant && <p className="muted">{p.variant}</p>}
        <div className="row" style={{ gap: 6 }}>
          <span className="pill">source: {p.source}</span>
          {p.is_sandbox && <span className="dev-tag">sandbox development data</span>}
          <span className="faint">added by</span> <Actor actor={p.created_by} />
          <span className="faint">{ago(p.created_at)}</span>
        </div>
        <pre className="code">{JSON.stringify(p.specs, null, 2)}</pre>
      </div>
      <div className="panel table-scroll">
        <h2>Listings</h2>
        <table className="table">
          <thead>
            <tr><th>Retailer</th><th>External ID</th><th>Condition</th><th className="num">Price</th><th>Stock</th><th>Checked</th><th>Changed</th></tr>
          </thead>
          <tbody>
            {listings.map((l: any) => (
              <tr key={l.id}>
                <td>{l.retailer_name}</td>
                <td className="mono">{l.external_id}</td>
                <td>{l.condition}</td>
                <td className="num">{money(l.current_price_cents)}</td>
                <td>{l.in_stock === false ? "out" : l.in_stock ? "in" : "—"}</td>
                <td className="faint">{ago(l.last_checked_at)}</td>
                <td className="faint">{ago(l.last_changed_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel table-scroll">
        <div className="row">
          <h2 style={{ margin: 0 }}>Forecast history</h2>
          <div className="spacer" />
          {backtest.brier != null && (
            <span className="faint">
              Backtest on this product: Brier {backtest.brier} over {backtest.points.length} replays (sale base rate {pct(backtest.baseRate)})
            </span>
          )}
        </div>
        <table className="table">
          <thead>
            <tr><th>Generated</th><th>By</th><th>Status</th><th>Recommendation</th><th className="num">Price then</th><th className="num">P(sale 30 d)</th><th>Evaluation</th></tr>
          </thead>
          <tbody>
            {forecasts.map((f: any) => {
              const ev = f.evaluation ? JSON.parse(f.evaluation) : null;
              return (
                <tr key={f.id}>
                  <td className="faint">{time(f.generated_at)}</td>
                  <td><Actor actor={f.actor} />{f.event_id && <> <Link to={`/workflows/${f.event_id}`} className="faint">event</Link></>}</td>
                  <td>{f.status}</td>
                  <td>{REC_LABEL[f.recommendation] ?? f.recommendation} {f.confidence !== "none" && <span className="faint">({f.confidence})</span>}</td>
                  <td className="num">{money(f.price_at_generation_cents)}</td>
                  <td className="num">{pct(f.p_sale_30d)}</td>
                  <td>{ev ? `${ev.sale_occurred ? "sale happened" : "no sale"} · Brier ${ev.brier}` : <span className="faint">pending (30 d)</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
