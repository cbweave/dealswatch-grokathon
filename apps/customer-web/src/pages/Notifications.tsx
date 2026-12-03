import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ago, api } from "../api";
import { useSession } from "../session";
import { SignInPrompt } from "./Watchlists";

const KIND: Record<string, string> = {
  target_reached: "Target reached",
  price_drop: "Price drop",
  historical_low: "Lowest price",
  new_match: "New match",
  better_alternative: "Better option",
  back_in_stock: "Back in stock",
  sale_predicted: "Sale likely soon",
};

export function Notifications() {
  const { user, loading, refresh } = useSession();
  const [items, setItems] = useState<any[] | null>(null);
  useEffect(() => {
    if (!user) return;
    api("/notifications").then((r) => {
      setItems(r.items);
      if (r.items.some((n: any) => !n.read_at)) api("/notifications/read", { body: {} }).then(refresh);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);
  if (!loading && !user) return <SignInPrompt />;
  return (
    <div className="stack">
      <h1>Alerts</h1>
      <div className="card">
        {items === null ? (
          <div className="empty">Loading…</div>
        ) : items.length === 0 ? (
          <div className="empty">No alerts yet. DealWatch will let you know when something is worth buying.</div>
        ) : (
          items.map((n) => (
            <div key={n.id} className={`notif${n.read_at ? "" : " unread"}`}>
              <span className={`ndot${n.read_at ? " read" : ""}`} />
              <div style={{ flex: 1 }}>
                <div className="row" style={{ gap: 8 }}>
                  <span className="pill info">{KIND[n.kind] ?? n.kind}</span>
                  <span className="faint">{ago(n.created_at)}</span>
                </div>
                <div className="ntitle" style={{ marginTop: 4 }}>{n.title}</div>
                <p className="muted" style={{ margin: "2px 0 4px" }}>{n.body}</p>
                <div className="row" style={{ gap: 12 }}>
                  {n.product_id && <Link to={`/p/${n.product_id}`}>View product</Link>}
                  {n.watchlist_id && <Link to={`/watchlists/${n.watchlist_id}`}>Open watchlist</Link>}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
