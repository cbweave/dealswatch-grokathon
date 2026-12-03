import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ago, api, money, pct, REC_LABEL } from "../api";
import { BackLink, DevDataNotice, ForecastStrip, ProductImage } from "../components/bits";
import { PriceChart } from "../components/PriceChart";
import { useSession } from "../session";
import { InlineAccount } from "../components/InlineAccount";

export function Product() {
  const { id } = useParams();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    api(`/products/${id}`)
      .then(setData)
      .catch((e) => setError(e.message));
  useEffect(() => {
    setData(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (error) return <div className="empty">{error}</div>;
  if (!data) return <div className="empty">Loading…</div>;
  const { product, offers, history, forecast: f, watch, variants, category, reference_prices } = data;
  const everLow = reference_prices?.find((r: any) => r.kind === "all_time_low");
  const best = offers.find((o: any) => o.condition === "new" && o.in_stock !== false) ?? offers[0];
  const stats = f?.stats;
  // With under three weeks of history there's no meaningful "regular" price yet, so compare with
  // the retailer's list price instead and say so.
  const historyOk = f?.status === "ok";
  const regular: number | null = historyOk ? stats?.reference_cents ?? null : best?.list_price_cents ?? null;
  const specLabel = (k: string) => category?.attributes.find((a: any) => a.key === k);

  return (
    <div className="stack">
      <BackLink />
      {product.is_sandbox && <DevDataNotice />}
      <div className="two-col">
        <div className="stack">
          <div className="card product-head">
            <ProductImage src={product.image_url} alt="" category={product.category} className="hero-img" />
            <div style={{ minWidth: 0 }}>
            <p className="kicker">{[category?.label ?? product.category, product.brand].filter(Boolean).join(" · ")}</p>
            <h1>{product.name}</h1>
            {product.variant && <p className="muted">{product.variant}</p>}
            <div className="row" style={{ marginTop: 8 }}>
              <span className="price big">{money(best?.current_price_cents)}</span>
              {regular && best?.current_price_cents < regular * 0.97 && (
                <>
                  <span className="strike" title={historyOk ? "Typical price from DealWatch's history" : "Retailer's list price"}>{money(regular)}</span>
                  <span className="pill good">-{pct(1 - best.current_price_cents / regular)}</span>
                </>
              )}
              {best && <span className="muted">at {best.retailer_name}</span>}
            </div>
            <dl className="stat-row">
              <Stat label="Lowest recorded" value={money(stats?.all_time_low_cents)} sub={stats?.all_time_low_day ?? ""} />
              {everLow && <Stat label="Lowest ever, all stores" value={money(everLow.price_cents)} sub={everLow.observed_on ?? ""} />}
              {historyOk ? (
                <>
                  <Stat label="Typical price" value={money(stats?.reference_cents)} />
                  <Stat label="Sales per year" value={stats?.sales_per_year != null ? `≈ ${Math.round(stats.sales_per_year)}` : "—"} />
                </>
              ) : (
                <Stat label="Retailer list price" value={money(best?.list_price_cents)} />
              )}
              <Stat label="History" value={stats ? `${stats.days_covered} day${stats.days_covered === 1 ? "" : "s"}` : "—"} />
            </dl>
            {!product.is_sandbox && stats && stats.days_covered < 21 && (
              <p className="faint" style={{ marginTop: 8 }}>
                DealWatch started tracking this product on {stats.first_day}. Price history builds from here; forecasts start after 3 weeks.
              </p>
            )}
            </div>
          </div>

          <div className="card">
            <div className="row" style={{ marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>Price history & forecast</h2>
            </div>
            {history.length < 2 ? (
              <div className="empty">DealWatch started recording this product's price today. The chart fills in as prices are checked each hour.</div>
            ) : (
              <PriceChart history={history} band={f?.status === "ok" ? f.band : []} target={watch?.target_price_cents} low={stats?.all_time_low_cents} />
            )}
          </div>

          {f?.status === "ok" && (
            <div className="card">
              <h2>Chance of a sale, week by week</h2>
              <p className="faint" style={{ marginBottom: 12 }}>Like a weather forecast: the chance this product goes on sale each week, and the price range a sale would likely bring.</p>
              <ForecastStrip windows={f.windows} />
            </div>
          )}

          <div className="card">
            <h2>Where to buy</h2>
            <div className="table-scroll">
            <table className="table">
              <caption className="visually-hidden">Current offers for {product.name}</caption>
              <thead>
                <tr>
                  <th scope="col">Retailer</th>
                  <th scope="col">Condition</th>
                  <th className="num" scope="col">Price</th>
                  <th scope="col">Stock</th>
                  <th scope="col">Checked</th>
                </tr>
              </thead>
              <tbody>
                {offers.map((o: any) => (
                  <tr key={o.id}>
                    <td>
                      {o.url ? (
                        <a href={o.url} target="_blank" rel="noreferrer nofollow">{o.retailer_name}</a>
                      ) : (
                        o.retailer_name
                      )}
                      {o.retailer_sandbox && <span className="dev-tag" style={{ marginLeft: 6 }}>Simulated</span>}
                    </td>
                    <td style={{ textTransform: "capitalize" }}>{o.condition}</td>
                    <td className="num"><strong>{money(o.current_price_cents)}</strong></td>
                    <td>{o.in_stock === false ? <span className="pill bad">Out</span> : o.in_stock ? <span className="pill good">In stock</span> : "—"}</td>
                    <td className="faint">{ago(o.last_checked_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>

          {Object.keys(product.specs).length > 0 && (
            <div className="card">
              <h2>Specifications</h2>
              <table className="table">
                <caption className="visually-hidden">Specifications</caption>
                <tbody>
                  {Object.entries(product.specs).map(([k, v]) => {
                    const a = specLabel(k);
                    return (
                      <tr key={k}>
                        <th className="muted" scope="row" style={{ width: "40%", fontWeight: 600 }}>{a?.label ?? k}</th>
                        <td>{Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "Yes" : "No") : `${v}${a?.unit ? ` ${a.unit}` : ""}`}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {product.is_sandbox && <p className="faint" style={{ marginTop: 8 }}>Sandbox catalog specs are approximate.</p>}
            </div>
          )}
        </div>

        <aside className="stack">
          <Recommendation f={f} price={best?.current_price_cents ?? null} />
          <TrackBox productId={product.id} watch={watch} price={best?.current_price_cents} onChange={load} />
          {variants.length > 0 && (
            <div className="card">
              <h3>Other configurations</h3>
              <p className="faint">Different variants are tracked separately.</p>
              {variants.map((v: any) => (
                <div key={v.product_id} className="row" style={{ padding: "6px 0" }}>
                  <Link to={`/p/${v.product_id}`} style={{ flex: 1 }}>{v.variant ?? v.name}</Link>
                  <strong>{money(v.best_price_cents)}</strong>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {value}
        {sub && <div className="faint">{sub}</div>}
      </dd>
    </div>
  );
}

function Recommendation({ f, price }: { f: any; price: number | null }) {
  if (!f) return null;
  const reached = f.target_price_cents != null && price != null && price <= f.target_price_cents;
  return (
    <div className={`rec ${f.recommendation}`}>
      <div className="faint">DealWatch says</div>
      <div className="verdict">{REC_LABEL[f.recommendation]}</div>
      <p>{f.headline}</p>
      {f.status === "ok" && (
        <div className="row" style={{ gap: 16, margin: "8px 0" }}>
          <div>
            <div className="faint">Sale in 30 days</div>
            <strong>{pct(f.p_sale_30d)}</strong>
          </div>
          <div>
            <div className="faint">Likely sale price</div>
            <strong>{money(f.expected_sale_low_cents)}–{money(f.expected_sale_high_cents)}</strong>
          </div>
          {f.target_price_cents && (
            <div>
              <div className="faint">{reached ? `Your target ${money(f.target_price_cents)}` : `Reaches ${money(f.target_price_cents)} (8 wk)`}</div>
              <strong>{reached ? "Reached" : pct(f.p_target_horizon)}</strong>
            </div>
          )}
        </div>
      )}
      <ul className="evidence">
        {f.evidence.map((e: string) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
      {f.limitations.length > 0 && (
        <p className="faint" style={{ marginTop: 8 }}>
          {f.confidence !== "none" && <>Confidence: {f.confidence}. </>}
          {f.limitations.join(" ")}
        </p>
      )}
    </div>
  );
}

function TrackBox({ productId, watch, price, onChange }: { productId: string; watch: any; price: number | null; onChange: () => void }) {
  const { user } = useSession();
  const [target, setTarget] = useState(watch?.target_price_cents ? String(watch.target_price_cents / 100) : "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const cents = () => (target ? Math.round(Number(target) * 100) : null);
  const trackedMsg = (c: number | null) => (c ? `We'll alert you at ${money(c)} or less.` : "Tracking. We'll alert you on meaningful drops.");
  async function save() {
    if (!user) return setJoining(true);
    setBusy(true);
    setMsg(null);
    try {
      await api("/watches", { body: { product_id: productId, target_price_cents: cents() } });
      setMsg(trackedMsg(cents()));
      onChange();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    await api(`/watches/${watch.id}`, { method: "DELETE" });
    onChange();
  }
  return (
    <div className="card">
      <h3>{watch ? "You're tracking this product" : "Track this exact product"}</h3>
      <p className="faint">This follows one product. A watchlist follows a description, such as “a keyboard under $100.”</p>
      <label className="field">
        <span>Target price (optional)</span>
        <input
          className="input"
          inputMode="decimal"
          placeholder={price ? `e.g. ${Math.round((price * 0.85) / 100)}` : "e.g. 79"}
          value={target}
          onChange={(e) => setTarget(e.target.value.replace(/[^0-9.]/g, ""))}
        />
      </label>
      <div className="row" style={{ marginTop: 10 }}>
        <button className="btn primary" onClick={save} disabled={busy}>
          {watch ? "Update" : "Track price"}
        </button>
        {watch && (
          <button className="link-btn" onClick={stop}>
            Stop tracking
          </button>
        )}
      </div>
      {!user && joining && (
        <InlineAccount
          then={{ watch: { product_id: productId, target_price_cents: cents() } }}
          title="Create a free account to track it"
          note={`DealWatch needs somewhere to send the alert${target ? ` when it reaches ${money(cents())}` : ""}. Tracking starts as soon as you're in.`}
          cta="Create account and track"
          onDone={(r) => {
            setJoining(false);
            setMsg(r.follow_up_error ?? trackedMsg(cents()));
            onChange();
          }}
        />
      )}
      {msg && <p className="faint" style={{ marginTop: 8 }}>{msg}</p>}
    </div>
  );
}
