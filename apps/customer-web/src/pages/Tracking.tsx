import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, money } from "../api";
import { ProductImage, RecPill } from "../components/bits";
import { useSession } from "../session";
import { SignInPrompt } from "./Watchlists";

export function Tracking() {
  const { user, loading } = useSession();
  const [items, setItems] = useState<any[] | null>(null);
  const load = () => api("/watches").then((r) => setItems(r.items));
  useEffect(() => {
    if (user) load();
  }, [user]);
  if (loading) return <div className="empty">Loading…</div>;
  if (!loading && !user) {
    return (
      <SignInPrompt
        title="Product tracking lives in your account"
        detail="Tracking follows one exact product and alerts you at your target price. A watchlist follows a description instead."
      />
    );
  }
  return (
    <div className="stack">
      <div>
        <p className="eyebrow">Exact products</p>
        <h1>Tracking</h1>
        <p className="muted">These are specific products, not shopping goals. DealWatch alerts you when one hits your target or drops in a meaningful way. For “a keyboard under $100,” use a watchlist.</p>
      </div>
      {items === null ? (
        <div className="empty">Loading…</div>
      ) : items.length === 0 ? (
        <div className="card empty">
          <p>You're not tracking a product yet. Open one and choose “Track price,” or paste its link into search.</p>
          <Link className="btn" to="/">Find a product</Link>
        </div>
      ) : (
        <ul className="candidate-list card">
          {items.map((w) => {
            const hit = w.target_price_cents && w.product.best_price_cents != null && w.product.best_price_cents <= w.target_price_cents;
            return (
              <li key={w.id} className="candidate">
                <ProductImage src={w.product.image_url} alt="" category={w.product.category} />
                <div className="candidate-copy">
                  <Link to={`/p/${w.product_id}`}><strong>{w.product.name}</strong></Link>
                  <p className="faint">{w.product.best_retailer}</p>
                  <div className="row" style={{ gap: 10 }}>
                    <span className="price">{money(w.product.best_price_cents)}</span>
                    <span className="faint">Target {w.target_price_cents ? money(w.target_price_cents) : "any meaningful drop"}</span>
                    {hit && <span className="pill good">Target reached</span>}
                    <RecPill rec={w.product.forecast?.recommendation} />
                  </div>
                  <button
                    className="link-btn"
                    onClick={async () => {
                      await api(`/watches/${w.id}`, { method: "DELETE" });
                      load();
                    }}
                  >
                    Stop tracking
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
