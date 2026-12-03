import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, money, pct, type ProductCard } from "../api";
import { CategoryGlyph, ProductCardView, ProductImage, Spinner } from "../components/bits";
import { useInfinite } from "../components/useInfinite";
import { useSession } from "../session";

type DealCard = ProductCard & { off_pct?: number; regular_cents?: number | null; at_low?: boolean; basis?: "history" | "retailer" };

const SETUP = ["mouse", "keyboard", "headphones", "monitor"] as const;

const SERVICES = [
  {
    to: "/search",
    title: "Smart search",
    detail: "Look up a name, paste a product link, or describe what you need.",
    icon: "search",
  },
  {
    to: "/watchlists",
    title: "Watchlists",
    detail: "More than a bookmark: products are matched to your goal, including ones just over budget, and prices stay current.",
    icon: "watch",
  },
  {
    to: "/tracking",
    title: "Price tracking",
    detail: "Follow one exact product and get an alert when it hits your price.",
    icon: "track",
  },
  {
    to: "/notifications",
    title: "Alerts",
    detail: "Price drops, new matches, and reached targets show up in one place.",
    icon: "alert",
  },
] as const;

export function Home({ dealsOnly }: { dealsOnly?: boolean }) {
  const [view, setView] = useState<"deals" | "all">("deals");
  const deals = useInfinite<any>(view === "deals" ? "/deals" : "/search?all=1", view === "deals" ? "items" : "results");
  const [cats, setCats] = useState<{ key: string; label: string; count: number }[]>([]);
  const [spotlight, setSpotlight] = useState<DealCard[]>([]);
  const [goals, setGoals] = useState<any[] | null>(null);
  const { user } = useSession();
  const nav = useNavigate();
  useEffect(() => {
    api("/categories").then((r) => setCats(r.items)).catch(() => undefined);
    api("/deals?limit=48").then((r) => setSpotlight(r.items ?? [])).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!user) return setGoals(null);
    api("/watchlists").then((r) => setGoals(r.items ?? [])).catch(() => setGoals([]));
  }, [user]);
  const sandbox: any[] = deals.extra?.sandbox ?? [];
  const biggest = spotlight.slice(0, 8);
  const under100 = spotlight.filter((p) => p.best_price_cents != null && p.best_price_cents <= 10000).slice(0, 8);
  const setup = SETUP.map((key) => spotlight.find((p) => p.category === key)).filter((p): p is DealCard => Boolean(p));
  return (
    <div>
      {dealsOnly ? (
        <section className="discover" aria-labelledby="discover-title">
          <p className="eyebrow">Worth a look right now</p>
          <h1 id="discover-title">The drops, the budget picks, and the upgrades.</h1>
          <p className="lede">Live prices from retailers DealWatch already follows. Search or a watchlist is in the header whenever you know what you need.</p>
        </section>
      ) : (
        <section className="store-hero" aria-labelledby="home-title">
          <div>
            <p className="eyebrow">Consumer electronics</p>
            <h1 id="home-title">Shop smarter. Buy at the right time.</h1>
            <p className="lede">Today’s prices on gear worth buying, with a way to keep watching the products you care about.</p>
            <div className="row">
              <Link className="btn primary" to="/deals">Shop deals</Link>
              <a className="btn" href="#categories">Browse categories</a>
            </div>
          </div>
          {biggest.length > 0 && <HeroStage deals={spotlight.slice(0, 9)} />}
        </section>
      )}
      {!dealsOnly && (
        <section className="services" aria-labelledby="services-title">
          <h2 id="services-title" className="visually-hidden">What you can do</h2>
          <ul>
            {SERVICES.map((s) => (
              <li key={s.to}>
                <Link className="service-card" to={s.to}>
                  <ServiceIcon name={s.icon} />
                  <strong>{s.title}</strong>
                  <p>{s.detail}</p>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {user && goals && goals.length > 0 && (
        <section className="goal-home" aria-labelledby="your-goals">
          <div className="shelf-head">
            <div>
              <h2 id="your-goals">Picking up where you left off</h2>
              <p>Your watchlists keep matching products and prices current. Open one to see what changed.</p>
            </div>
            <Link to="/watchlists">All watchlists</Link>
          </div>
          <ul className="goal-grid">
            {goals.slice(0, 3).map((w) => (
              <li key={w.watchlist_id}>
                <Link className="goal-card" to={`/watchlists/${w.watchlist_id}`}>
                  <span className={`pill ${w.status === "active" ? "good" : w.status === "failed" ? "bad" : "info"}`}>
                    {w.status === "active" ? "Watching" : w.status === "paused" ? "Paused" : w.status === "interpreting" ? "Setting up" : "Needs attention"}
                  </span>
                  <p className="goal-quote">“{w.prompt}”</p>
                  {w.best ? (
                    <p className="muted">Best in budget: {w.best.name} · {money(w.best.price_cents)}</p>
                  ) : (
                    <p className="muted">{w.status === "active" ? "Nothing in budget yet. Still watching for a sale." : "Open this watchlist to see the latest."}</p>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {cats.length > 0 && (
        <nav className="cat-rail" id="categories" aria-label="Browse by category">
          <h2>Shop by category</h2>
          <ul className="cat-grid">
            {cats.map((c) => (
              <li key={c.key}>
                <button type="button" className="cat-tile" onClick={() => nav(`/search?category=${c.key}`)}>
                  <span className="cat-icon"><CategoryGlyph category={c.key} /></span>
                  <strong>{c.label}</strong>
                  <span className="faint">{c.count} products</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <Shelf title="Biggest price drops" detail="Live retailer prices with the steepest cut from the regular price." items={biggest} />
      <Shelf title="Deals under $100" detail="Useful electronics that are under $100 right now." items={under100} />
      {setup.length > 0 && (
        <section aria-labelledby="upgrade-setup">
          <div className="shelf-head">
            <div>
              <h2 id="upgrade-setup">Upgrade your setup</h2>
              <p>One strong price in each part of a desk: mouse, keyboard, headphones, and monitor.</p>
            </div>
          </div>
          <div className="setup-grid">
            {setup.map((p) => (
              <ProductCardView key={p.product_id} p={p} layout="setup" />
            ))}
          </div>
        </section>
      )}
      {sandbox.length > 0 && (
        <>
          <div className="section-title">
            <h2>Sandbox market</h2>
            <span className="dev-tag">Simulated</span>
            <span className="faint">Simulated prices with a year of history, for trying forecasts</span>
          </div>
          <ul className="grid product-grid">
            {sandbox.map((d) => (
              <li key={d.product_id}>
                <ProductCardView p={d} />
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="section-title">
        <h2>{view === "deals" ? "All current discounts" : "The full catalog"}</h2>
        <div className="seg" role="group" aria-label="What to show">
          <button type="button" aria-pressed={view === "deals"} className={view === "deals" ? "on" : ""} onClick={() => setView("deals")}>
            Deals right now
          </button>
          <button type="button" aria-pressed={view === "all"} className={view === "all" ? "on" : ""} onClick={() => setView("all")}>
            Everything we track
          </button>
        </div>
        <span className="faint">
          {view === "deals"
            ? "Live prices from real retailers, compared with their regular price"
            : "Every product DealWatch monitors, on sale or not. Prices are checked hourly."}
        </span>
      </div>
      <InfiniteGrid list={deals} empty={view === "deals" ? "No notable discounts at tracked retailers right now." : "Nothing tracked yet."} />
    </div>
  );
}

/**
 * The deals beside the headline: the biggest drops, rotating every few seconds. Pauses while the
 * pointer or keyboard focus is on it, and stays still for people who prefer reduced motion.
 */
function HeroStage({ deals }: { deals: DealCard[] }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const n = deals.length;
  useEffect(() => {
    if (n < 2 || paused || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setI((x) => (x + 1) % n), 5000);
    return () => clearInterval(t);
  }, [n, paused]);
  if (!n) return null;
  const at = (k: number) => deals[(i + k) % n];
  const feature = at(0);
  const side = n > 2 ? [at(1), at(2)] : n > 1 ? [at(1)] : [];
  return (
    <div
      className="hero-stage"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      aria-roledescription="carousel"
      aria-label="Biggest price drops"
    >
      <Link key={feature.product_id} className="stage-card feature" to={`/p/${feature.product_id}`} aria-live={paused ? "off" : "polite"}>
        <ProductImage src={feature.image_url} alt="" category={feature.category} className="stage-img" />
        <p className="kicker">Price drop{feature.best_retailer ? ` · ${feature.best_retailer}` : ""}</p>
        <h2 className="name">{feature.name}</h2>
        <div className="row">
          <span className="price">{money(feature.best_price_cents)}</span>
          {feature.regular_cents && feature.off_pct && feature.off_pct > 0.02 ? <span className="strike">{money(feature.regular_cents)}</span> : null}
          {feature.off_pct && feature.off_pct > 0.02 ? <span className="pill good">-{pct(feature.off_pct)}</span> : null}
        </div>
      </Link>
      {side.length > 0 && (
        <div className="hero-side">
          {side.map((p) => (
            <Link key={p.product_id} className="stage-card" to={`/p/${p.product_id}`}>
              <ProductImage src={p.image_url} alt="" category={p.category} className="stage-img" />
              <h2 className="name">{p.name}</h2>
              <div className="row">
                <span className="price">{money(p.best_price_cents)}</span>
                {p.off_pct && p.off_pct > 0.02 ? <span className="pill good">-{pct(p.off_pct)}</span> : null}
              </div>
            </Link>
          ))}
        </div>
      )}
      {n > 1 && (
        <div className="stage-dots" role="group" aria-label="Choose a deal">
          {deals.map((d, k) => (
            <button key={d.product_id} type="button" className={k === i ? "on" : ""} aria-label={`Show ${d.name}`} aria-pressed={k === i} onClick={() => setI(k)}>
              <span style={k === i && !paused ? { animationDuration: "5s" } : undefined} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ServiceIcon({ name }: { name: "search" | "watch" | "track" | "alert" }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <span className="cat-icon" aria-hidden>
      <svg width="22" height="22" viewBox="0 0 32 32">
        {name === "search" && <path {...common} d="M14 6a8 8 0 1 1 0 16 8 8 0 0 1 0-16zm6.5 14.5L26 26" />}
        {name === "watch" && <path {...common} d="M8 8h16v14H8zM12 8V6h8v2M12 26h8M16 15v4l3 2" />}
        {name === "track" && <path {...common} d="M7 22l6-8 4 4 8-10M7 26h18" />}
        {name === "alert" && <path {...common} d="M8 20h16l-2-3V13a6 6 0 0 0-12 0v4zM13 22a3 3 0 0 0 6 0" />}
      </svg>
    </span>
  );
}

function Shelf({ title, detail, items }: { title: string; detail: string; items: DealCard[] }) {
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  if (!items.length) return null;
  return (
    <section aria-labelledby={id}>
      <div className="shelf-head">
        <div>
          <h2 id={id}>{title}</h2>
          <p>{detail}</p>
        </div>
      </div>
      <ul className="rail">
        {items.map((p) => (
          <li key={p.product_id}>
            <ProductCardView p={p} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function InfiniteGrid({ list, empty }: { list: ReturnType<typeof useInfinite<any>>; empty: string }) {
  if (list.error && !list.items) return <div className="empty" role="alert">{list.error}</div>;
  if (list.items === null) return <div className="empty" role="status">Loading…</div>;
  if (list.items.length === 0) return <div className="empty">{empty}</div>;
  return (
    <>
      <ul className="grid product-grid">
        {list.items.map((d) => (
          <li key={d.product_id}>
            <ProductCardView p={d} />
          </li>
        ))}
      </ul>
      <div ref={list.sentinel} className="empty" style={{ padding: 24 }}>
        {list.hasMore ? <Spinner /> : <span className="faint">That's everything.</span>}
      </div>
    </>
  );
}
