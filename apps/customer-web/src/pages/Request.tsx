import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { ProductCardView, Spinner } from "../components/bits";

export function RequestPage() {
  const { id } = useParams();
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await api(`/requests/${id}`);
        if (stop) return;
        setData(r);
        if (r.request.status === "queued" || r.request.status === "working") timer = setTimeout(tick, 1500);
      } catch (e) {
        setError((e as Error).message);
      }
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id]);
  if (error) return <div className="empty">{error}</div>;
  if (!data) return <div className="empty">Loading…</div>;
  const { request, steps, result, products, watchlist_id, executor } = data;
  const working = request.status === "queued" || request.status === "working";
  const title = request.kind === "intent" ? "Building your watchlist" : request.kind === "url" ? "Checking that product" : "Searching retailers";
  return (
    <div className="stack">
      <div className="card">
        <div className="faint">{request.kind === "intent" ? "Setting up a watchlist for" : request.kind === "url" ? "Checking this product" : "Looking beyond the catalog"}</div>
        <h1 style={{ fontSize: 22, wordBreak: "break-word" }}>{request.input}</h1>
        {request.kind === "intent" && <p className="muted">When this finishes, the watchlist stays active and updates as prices change.</p>}
        {working ? (
          <>
            <div className="row" style={{ marginTop: 8 }}>
              <Spinner />
              <strong>{title}…</strong>
            </div>
            <p className="faint" style={{ marginTop: 6 }}>
              {request.status === "queued" ? "Queued. This usually starts within a minute." : "Working on it. You can leave this page; results are saved to your account."}
            </p>
          </>
        ) : request.status === "failed" ? (
          <div className="notice bad" style={{ marginTop: 8 }}>{result?.headline ?? "We couldn't complete this request."}</div>
        ) : (
          <div style={{ marginTop: 8 }}>
            <h2>{result?.headline}</h2>
            {result?.details && <p className="muted">{result.details}</p>}
          </div>
        )}
        {steps.length > 0 && (
          <ul className="steps">
            {steps.map((s: any) => (
              <li key={s.label}>
                <span className="dot">✓</span>
                {s.label}
              </li>
            ))}
            {working && (
              <li>
                <Spinner />
                Working…
              </li>
            )}
          </ul>
        )}
        {executor && (
          <p className="faint operator-note">
            {executor === "grok-bot" ? "Handled by Grok Bot, DealWatch's operations assistant." : "Handled by DealWatch's stand-in operator (Grok Bot isn't connected)."}
          </p>
        )}
      </div>
      {watchlist_id && !working && (
        <div className="row">
          <Link className="btn primary" to={`/watchlists/${watchlist_id}`}>Open your watchlist</Link>
          <span className="faint">DealWatch keeps watching and will alert you when something worth buying shows up.</span>
        </div>
      )}
      {products.length > 0 && (
        <div className="grid">
          {products.map((p: any) => (
            <ProductCardView key={p.product_id} p={p} />
          ))}
        </div>
      )}
    </div>
  );
}
