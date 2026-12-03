import { useEffect, useRef, useState } from "react";
import { useInfinite } from "../components/useInfinite";
import { InfiniteGrid } from "./Home";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api, type ProductCard } from "../api";
import { BackLink, Spinner } from "../components/bits";
import { useSession } from "../session";
import { InlineAccount } from "../components/InlineAccount";

function looksLikeIntent(q: string): boolean {
  const t = q.toLowerCase();
  return t.split(/\s+/).length >= 4 && /\b(find|looking for|want|need|under|below|less than|at least|with|for)\b|\$\d/.test(t);
}

const CATEGORY_ASKS: Record<string, string> = {
  mouse: "Wireless gaming mouse under 60 g for less than $80",
  keyboard: "Hall effect keyboard under $100",
  monitor: "1440p OLED monitor, 240 Hz or more, under $500",
  laptop: "Laptop with 32 GB RAM for engineering under $1,200",
  headphones: "Noise cancelling headphones under $200",
  gpu: "Graphics card for 1440p gaming under $400",
  "video-game": "Story game under $20",
};

export function Search() {
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const category = params.get("category") ?? "";
  const isUrl = /^https?:\/\//i.test(q.trim());
  const [error, setError] = useState<string | null>(null);
  const [categoryLabel, setCategoryLabel] = useState<string | null>(null);
  const list = useInfinite<ProductCard>(isUrl || (!q && !category) ? null : `/search?q=${encodeURIComponent(q)}&category=${encodeURIComponent(category)}`, "results");
  const results = list.items;
  const total: number | null = list.extra?.total ?? null;
  const [busy, setBusy] = useState(false);
  const [joining, setJoining] = useState(false);
  const { user } = useSession();
  const nav = useNavigate();
  const startedUrl = useRef<string | null>(null);

  async function submit(kind: "url" | "intent" | "search", track = false) {
    setBusy(true);
    setError(null);
    try {
      const r = await api("/requests", { body: { input: q, kind, track } });
      nav(`/r/${r.request_id}`, { replace: kind === "url" });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  useEffect(() => {
    setError(null);
    if (isUrl && startedUrl.current !== q) {
      startedUrl.current = q;
      submit("url");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  useEffect(() => {
    if (!category) return setCategoryLabel(null);
    api("/categories").then((r) => setCategoryLabel(r.items.find((c: any) => c.key === category)?.label ?? category));
  }, [category]);

  if (!q && !category) {
    return (
      <div className="stack">
        <p className="eyebrow">Smart search</p>
        <h1>Search</h1>
        <p className="muted">Use the bar above for a product name, a store link, or a short description such as “hall effect keyboard under $100.”</p>
        <div className="examples" aria-label="Example searches">
          {[
            "Hall effect keyboard under $100",
            "Wireless gaming mouse under 60 g for less than $80",
            "Keychron",
          ].map((example) => (
            <button key={example} type="button" className="chip" onClick={() => nav(`/search?q=${encodeURIComponent(example)}`)}>
              {example}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (isUrl) {
    return (
      <div className="card">
        <div className="row">
          {busy && <Spinner />}
          <div>
            <h2>Looking up that product…</h2>
            <p className="muted" style={{ wordBreak: "break-all" }}>{q}</p>
          </div>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    );
  }

  const intent = q && looksLikeIntent(q);
  const categoryAsk = !q && category ? CATEGORY_ASKS[category] : undefined;
  const watchlistCta = (
    <aside className="intent-panel card">
      <p className="kicker">Keep watching this</p>
      <h2>Turn this request into a watchlist</h2>
      <p className="muted">
        DealWatch will sort out what “{q}” needs, keep products that fit — including ones just over budget — and alert you when a price is worth taking.
      </p>
      {(user || !joining) && (
        <button className="btn primary" disabled={busy} onClick={() => (user ? submit("intent") : setJoining(true))}>
          {busy ? "Starting…" : "Create watchlist"}
        </button>
      )}
      {!user && joining && (
        <InlineAccount
          then={{ request: { input: q, kind: "intent" } }}
          title="Create a free account to start it"
          note="DealWatch needs somewhere to send your alerts. The watchlist starts as soon as you're in; nothing to retype."
          cta="Create account and start"
          onDone={(r) => (r.request_id ? nav(`/r/${r.request_id}`) : r.follow_up_error ? setError(r.follow_up_error) : nav("/watchlists"))}
        />
      )}
      {error && <p className="error" style={{ marginTop: 8 }}>{error}</p>}
    </aside>
  );

  const resultsBody = results === null ? (
    <div className="empty" role="status">Searching…</div>
  ) : results.length === 0 && intent ? (
    <div className="card empty">
      <p>No product names match those exact words, which is normal for a description.</p>
      <p className="muted">A watchlist checks every product against what you asked for instead.</p>
    </div>
  ) : results.length === 0 ? (
    <div className="card empty">
      <p>Nothing in the catalog matches that yet.</p>
      {q && !intent && (
        <>
          <p className="muted">DealWatch can look beyond the current catalog, or you can describe the product with a budget and it can watch for it.</p>
          <button className="btn" disabled={busy} onClick={() => submit("search")}>
            {busy ? "Asking…" : "Search retailers for this"}
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  ) : (
    <>
      <div className="row">
        <p className="muted" aria-live="polite" style={{ margin: 0 }}>{total ?? results.length} product{(total ?? results.length) === 1 ? "" : "s"} in the catalog</p>
        <div className="spacer" />
        {q && !intent && (
          <button className="link-btn" disabled={busy} onClick={() => submit("search")}>
            Not what you meant? Search retailers
          </button>
        )}
      </div>
      <InfiniteGrid list={list} empty="Nothing found." />
    </>
  );

  return (
    <div className="stack">
      <BackLink />
      {q ? (
        <>
          <p className="eyebrow">{intent ? "Your request" : "Catalog matches"}</p>
          <h1 id="results-heading">“{q}”</h1>
        </>
      ) : (
        categoryLabel && <h1 id="results-heading">{categoryLabel}</h1>
      )}
      {categoryAsk && (
        <div className="ask-strip">
          <p>Or describe what you need. For example, “{categoryAsk}”.</p>
          <button type="button" className="btn" onClick={() => nav(`/search?q=${encodeURIComponent(categoryAsk)}`)}>
            Try this request
          </button>
        </div>
      )}
      {intent ? (
        <div className="results-layout">
          <div className="stack">{resultsBody}</div>
          {watchlistCta}
        </div>
      ) : (
        resultsBody
      )}
      {!intent && q && results && results.length > 0 && (
        <div className="ask-strip">
          <p>Add a budget or a must-have, such as “under $80”, and DealWatch can turn the search into a watchlist that keeps checking the price.</p>
        </div>
      )}
    </div>
  );
}
