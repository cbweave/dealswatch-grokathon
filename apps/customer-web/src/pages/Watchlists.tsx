import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ago, api, money, pct } from "../api";
import { ProductImage, RecPill, Spinner } from "../components/bits";
import { useSession } from "../session";
import { InlineAccount } from "../components/InlineAccount";

export function Watchlists() {
  const { user, loading } = useSession();
  const [items, setItems] = useState<any[] | null>(null);
  const [prompt, setPrompt] = useState("");
  const ideas = [
    "Wireless gaming mouse under 60 g for less than $80",
    "1440p OLED monitor, 240 Hz or more, under $500",
    "Hall effect keyboard under $100",
  ];
  const [busy, setBusy] = useState(false);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nav = useNavigate();
  const load = () => api("/watchlists").then((r) => setItems(r.items));
  useEffect(() => {
    if (user) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);
  if (loading) return <div className="empty">Loading…</div>;
  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) return;
    // Guests describe what they want first; the account is created inline and the watchlist starts right after.
    if (!user) return setJoining(true);
    setBusy(true);
    setError(null);
    try {
      const r = await api("/requests", { body: { input: prompt, kind: "intent" } });
      nav(`/r/${r.request_id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <div>
        <p className="eyebrow">Your shopping goals</p>
        <h1>Watchlists</h1>
        <p className="muted">Describe what you want once. DealWatch keeps the products that fit, updates them as prices change, and tells you when one is worth buying. A watchlist follows a goal. Tracking follows a single product.</p>
      </div>
      <form className="card ask-card" onSubmit={create}>
        <label className="field">
          <span>What are you looking for?</span>
          <textarea className="input" rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. A 1440p OLED monitor with at least 240 Hz for under $500" maxLength={600} />
        </label>
        <div className="examples" aria-label="Example requests">
          {ideas.map((idea) => (
            <button key={idea} type="button" className="chip" onClick={() => setPrompt(idea)}>
              {idea}
            </button>
          ))}
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn primary" disabled={busy || !prompt.trim()}>{busy ? "Starting…" : "Start watching"}</button>
          {error && <span className="error">{error}</span>}
        </div>
      </form>
      {!user && joining && (
        <div className="card">
          <InlineAccount
            then={{ request: { input: prompt.trim(), kind: "intent" } }}
            title="Create a free account to start this watchlist"
            note="DealWatch needs somewhere to send your alerts. The watchlist starts as soon as you're in; nothing to retype."
            cta="Create account and start"
            onDone={(r) => (r.request_id ? nav(`/r/${r.request_id}`) : r.follow_up_error ? setError(r.follow_up_error) : load())}
          />
        </div>
      )}
      {!user ? (
        <p className="faint">Already have watchlists? <Link to="/signin?next=/watchlists">Sign in</Link> to see them.</p>
      ) : items === null ? (
        <div className="empty">Loading…</div>
      ) : items.length === 0 ? (
        <div className="card empty">
          <p>No watchlists yet. Describe a product above, or start from a search result that already sounds like a request.</p>
          <Link className="btn" to="/">Describe something on the home page</Link>
        </div>
      ) : (
        <ul className="goal-grid">
          {items.map((w) => (
            <li key={w.watchlist_id}>
              <Link to={`/watchlists/${w.watchlist_id}`} className="goal-card">
                <div className="row" style={{ gap: 6 }}>
                  <StatusPill status={w.status} />
                  <span className="faint">{w.match_count} in budget · {w.tracking_count} being watched</span>
                </div>
                <p className="goal-quote">“{w.prompt}”</p>
                {w.title && w.title !== w.prompt && <p className="faint">{w.title}</p>}
                {w.best ? (
                  <p className="muted">Best in budget right now: {w.best.name} · {money(w.best.price_cents)}</p>
                ) : (
                  w.status === "active" && <p className="muted">Nothing in budget yet. Still watching for a sale.</p>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    active: ["good", "Watching"],
    interpreting: ["info", "Setting up"],
    paused: ["", "Paused"],
    failed: ["bad", "Needs attention"],
  };
  const [cls, label] = map[status] ?? ["", status];
  return <span className={`pill ${cls}`}>{label}</span>;
}

const STATUS_LABEL: Record<string, [string, string]> = {
  match: ["good", "Fits & in budget"],
  over_budget: ["warn", "Fits, over budget"],
  rejected: ["", "Not a fit"],
  dismissed: ["", "Dismissed"],
};

export function WatchlistPage() {
  const { id } = useParams();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [showRejected, setShowRejected] = useState(false);
  const nav = useNavigate();
  const load = () =>
    api(`/watchlists/${id}`)
      .then((r) => {
        setData(r);
        setPrompt(r.watchlist.prompt);
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    if (!data?.watchlist.working) return;
    const t = setTimeout(load, 2000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  if (error) return <div className="empty">{error}</div>;
  if (!data) return <div className="empty">Loading…</div>;
  const { watchlist: w, candidates, category } = data;
  const spec = w.spec;
  const attr = (k: string) => category?.attributes.find((a: any) => a.key === k);

  async function patch(body: any) {
    await api(`/watchlists/${id}`, { method: "PATCH", body });
    await load();
  }
  async function removeConstraint(kind: "must" | "prefer", i: number) {
    const next = { ...spec, [kind]: spec[kind].filter((_: any, j: number) => j !== i) };
    await patch({ spec: next });
  }
  async function setBudget() {
    const v = window.prompt("New budget in dollars (leave empty for no budget)", spec?.budget_cents ? String(spec.budget_cents / 100) : "");
    if (v === null) return;
    const cents = v.trim() ? Math.round(Number(v.replace(/[^0-9.]/g, "")) * 100) : null;
    await patch({ spec: { ...spec, budget_cents: cents } });
  }
  const visible = candidates
    .filter((c: any) => showRejected || c.status === "match" || c.status === "over_budget")
    .sort((a: any, b: any) => order(a.status) - order(b.status) || (a.product.best_price_cents ?? 0) - (b.product.best_price_cents ?? 0));
  const hidden = candidates.length - candidates.filter((c: any) => c.status === "match" || c.status === "over_budget").length;

  return (
    <div className="stack">
      <div className="row">
        <div style={{ flex: 1, minWidth: 260 }}>
          <div className="row" style={{ gap: 8 }}>
            <StatusPill status={w.status} />
            {w.last_evaluated_at && <span className="faint">Updated {ago(w.last_evaluated_at)}</span>}
          </div>
          <h1 style={{ marginTop: 6 }}>{w.title}</h1>
          <p className="muted">This watchlist follows your request and refreshes as prices change. Open a product to track that exact one at a target price.</p>
        </div>
        {w.status === "active" && <button className="btn" onClick={() => patch({ status: "paused" })}>Pause</button>}
        {w.status === "paused" && <button className="btn" onClick={() => patch({ status: "active" })}>Resume</button>}
        <button
          className="btn"
          onClick={async () => {
            if (!window.confirm("Delete this watchlist?")) return;
            await api(`/watchlists/${id}`, { method: "DELETE" });
            nav("/watchlists");
          }}
        >
          Delete
        </button>
      </div>

      {w.working && (
        <div className="notice row">
          <Spinner /> DealWatch is updating this watchlist…
        </div>
      )}

      <div className="two-col">
        <div className="card">
          <div className="row">
            <h2 style={{ margin: 0 }}>Matching products</h2>
            <div className="spacer" />
            {hidden > 0 && (
              <button className="link-btn" onClick={() => setShowRejected(!showRejected)}>
                {showRejected ? "Hide" : "Show"} {hidden} excluded
              </button>
            )}
          </div>
          {visible.length === 0 ? (
            <div className="empty">{w.status === "interpreting" ? "Setting up…" : "Nothing fits yet. DealWatch adds products here as they appear or drop into range."}</div>
          ) : (
            <ul className="candidate-list">
              {visible.map((c: any) => {
                const st = c.live_status && c.live_status !== c.status && c.status !== "dismissed" ? c.live_status : c.status;
                const [cls, label] = STATUS_LABEL[st] ?? ["", st];
                return (
                  <li key={c.product_id} className="candidate">
                    <ProductImage src={c.product.image_url} alt="" category={c.product.category} />
                    <div className="candidate-copy">
                      <div className="row" style={{ gap: 8 }}>
                        <Link to={`/p/${c.product_id}`}><strong>{c.product.name}</strong></Link>
                        <span className={`pill ${cls}`}>{label}</span>
                      </div>
                      <p className="faint">{c.rationale}</p>
                      <div className="row" style={{ gap: 10 }}>
                        <span className="price">{money(c.product.best_price_cents)}</span>
                        <span className="faint">{c.product.best_retailer}</span>
                        {c.product.in_stock === false && <span className="pill bad">Out of stock</span>}
                        {c.forecast ? (
                          st === "over_budget" ? (
                            <span className="faint">
                              {c.forecast.p_target != null ? `${pct(c.forecast.p_target)} chance to hit budget in 8 wk` : "Not enough history to predict"}
                            </span>
                          ) : (
                            <>
                              <RecPill rec={c.forecast.recommendation} />
                              {st === "match" && c.forecast.p_sale_30d != null && c.forecast.recommendation === "wait" && (
                                <span className="faint">{pct(c.forecast.p_sale_30d)} chance of a sale in 30 d</span>
                              )}
                            </>
                          )
                        ) : null}
                      </div>
                      {c.status !== "dismissed" && (
                        <button
                          className="link-btn"
                          title="Remove from this watchlist"
                          onClick={async () => {
                            await api(`/watchlists/${id}/candidates/${c.product_id}/dismiss`, { method: "POST" });
                            load();
                          }}
                        >
                          Not this one
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <aside className="stack">
          <div className="card">
            <h3>Your request</h3>
            {editing ? (
              <>
                <textarea className="input" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={600} />
                <div className="row" style={{ marginTop: 8 }}>
                  <button
                    className="btn primary small"
                    onClick={async () => {
                      setEditing(false);
                      await patch({ prompt });
                    }}
                  >
                    Save & re-check
                  </button>
                  <button className="link-btn" onClick={() => setEditing(false)}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                <p className="muted">“{w.prompt}”</p>
                <button className="link-btn" onClick={() => setEditing(true)}>Edit request</button>
              </>
            )}
            {spec && (
              <div style={{ marginTop: 14 }}>
                <div className="faint">How DealWatch understood it</div>
                <p>{spec.summary}</p>
                <div className="faint" style={{ marginTop: 8 }}>Must have</div>
                <div className="row" style={{ gap: 6, marginTop: 4 }}>
                  {spec.must.length === 0 && <span className="faint">Nothing specific</span>}
                  {spec.must.map((m: any, i: number) => (
                    <span key={i} className="pill info">
                      {m.label ?? `${attr(m.attr)?.label ?? m.attr} ${m.op} ${m.value}`}
                      <button className="link-btn" aria-label="Remove requirement" onClick={() => removeConstraint("must", i)} style={{ marginLeft: 2 }}>×</button>
                    </span>
                  ))}
                </div>
                {spec.prefer.length > 0 && (
                  <>
                    <div className="faint" style={{ marginTop: 8 }}>Nice to have</div>
                    <div className="row" style={{ gap: 6, marginTop: 4 }}>
                      {spec.prefer.map((m: any, i: number) => (
                        <span key={i} className="pill">
                          {m.label ?? `${m.attr} ${m.op} ${m.value}`}
                          <button className="link-btn" aria-label="Remove preference" onClick={() => removeConstraint("prefer", i)} style={{ marginLeft: 2 }}>×</button>
                        </span>
                      ))}
                    </div>
                  </>
                )}
                <div className="row" style={{ marginTop: 10 }}>
                  <span className="faint">Budget</span>
                  <strong>{spec.budget_cents ? money(spec.budget_cents) : "None"}</strong>
                  <button className="link-btn" onClick={setBudget}>Change</button>
                </div>
                {spec.budget_cents && <p className="faint">Also tracking products up to {pct(spec.stretch_pct)} over budget in case they go on sale.</p>}
              </div>
            )}
          </div>
          <div className="card">
            <h3>Alerts for this watchlist</h3>
            {[
              ["newMatches", "New products that fit"],
              ["priceDrops", "Price drops on tracked products"],
              ["targetReached", "When something comes within budget"],
            ].map(([k, label]) => (
              <label key={k} className="toggle">
                <input type="checkbox" checked={w.notify[k] !== false} onChange={(e) => patch({ notify: { ...w.notify, [k]: e.target.checked } })} />
                {label}
              </label>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}

const order = (s: string) => ({ match: 0, over_budget: 1, rejected: 2, dismissed: 3 })[s] ?? 9;

export function SignInPrompt({
  title = "Sign in to see this page",
  detail = "Watchlists and price tracking are saved to your account.",
}: {
  title?: string;
  detail?: string;
}) {
  return (
    <div className="card empty">
      <h1>{title}</h1>
      <p>{detail}</p>
      <div className="row" style={{ justifyContent: "center" }}>
        <Link className="btn primary" to="/signin">Sign in</Link>
        <Link className="btn" to="/signup">Create a free account</Link>
      </div>
    </div>
  );
}
