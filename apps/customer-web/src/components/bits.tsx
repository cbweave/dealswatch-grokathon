import { Link, useNavigate } from "react-router-dom";
import { useRef, useState } from "react";
import { money, pct, REC_LABEL, shortDate, type ProductCard as Card } from "../api";

export function Logo() {
  return (
    <Link to="/" className="logo">
      <span className="logo-mark">
        <svg width="18" height="18" viewBox="0 0 32 32" aria-hidden>
          <path d="M5 21l6-6 5 5 11-11" stroke="white" strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      DealWatch
    </Link>
  );
}

export function Omnibox({ compact, initial = "", autoFocus }: { compact?: boolean; initial?: string; autoFocus?: boolean }) {
  const [value, setValue] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const v = value.trim();
    if (!v) return input.current?.focus();
    nav(`/search?q=${encodeURIComponent(v)}`);
  }
  return (
    <form className={`omnibox${compact ? " compact" : ""}`} onSubmit={submit} role="search">
      <input
        ref={input}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={compact ? "Describe what you want, or paste a link" : "Try: a quiet keyboard under $100"}
        aria-label="Describe what you want, search, or paste a product link"
        autoFocus={autoFocus}
      />
      <button className="btn primary" type="submit">
        {compact ? "Search" : "Show matches"}
      </button>
    </form>
  );
}

export function RecPill({ rec }: { rec: string | null | undefined }) {
  if (!rec || rec === "no_forecast") return null;
  const cls = rec === "buy_now" ? "good" : rec === "wait" ? "warn" : "";
  return <span className={`pill ${cls}`}>{REC_LABEL[rec] ?? rec}</span>;
}

export function CategoryGlyph({ category }: { category: string }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden>
      {category === "mouse" && <path {...common} d="M12 6h8a6 6 0 0 1 6 6v8a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8v-8a6 6 0 0 1 6-6zm4 0v8" />}
      {category === "keyboard" && <path {...common} d="M5 10h22v12H5zM9 14h2M14 14h2M19 14h2M9 18h8M20 18h3" />}
      {category === "headphones" && <path {...common} d="M8 16v6a3 3 0 0 0 3 3h1v-9H8zm16 0v6a3 3 0 0 1-3 3h-1v-9h4zM8 16a8 8 0 0 1 16 0" />}
      {category === "monitor" && <path {...common} d="M5 7h22v14H5zM12 25h8M16 21v4" />}
      {category === "laptop" && <path {...common} d="M6 8h20v11H6zM4 22h24" />}
      {category === "gpu" && <path {...common} d="M6 10h16v12H6zM22 14h4v6h-4M10 14h2M14 14h2M10 18h6" />}
      {category === "video-game" && <path {...common} d="M8 12h16a4 4 0 0 1 4 4v2a4 4 0 0 1-4 4h-2l-2-3h-4l-2 3H8a4 4 0 0 1-4-4v-2a4 4 0 0 1 4-4zm2 4v2m-1-1h2M21 16h.1M23 18h.1" />}
      {!["mouse", "keyboard", "headphones", "monitor", "laptop", "gpu", "video-game"].includes(category) && <path {...common} d="M8 8h16v16H8zM12 16h8" />}
    </svg>
  );
}

/**
 * How a photo sits on its tile, worked out from the photo itself when it loads (so new products
 * need nothing special):
 * - "blend": a plain white or near-white background. The photo is brightened just enough that its
 *   background is pure white, then multiplied onto the tile, so the background becomes the tile color.
 * - "fill": a plain colored or dark backdrop. The tile takes that color, so the backdrop continues
 *   to the tile's edges.
 * - "art": edges that aren't a plain backdrop (game art, lifestyle shots). The empty part of the tile
 *   shows a blurred, enlarged copy of the same picture, so it flows into its own colors.
 * - "plain": a transparent background; the photo simply sits on the tile.
 */
type PhotoLook = { mode: "blend"; gain: number } | { mode: "fill"; bg: string } | { mode: "art"; bg: string } | { mode: "plain" };
const looks = new Map<string, PhotoLook>();

function readLook(img: HTMLImageElement): PhotoLook | null {
  try {
    const w = 48;
    const h = Math.max(8, Math.round((w * img.naturalHeight) / Math.max(1, img.naturalWidth)));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h); // throws if the host doesn't allow reading pixels
    const edge: number[][] = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (x > 1 && x < w - 2 && y > 1 && y < h - 2) continue; // 2-pixel ring around the photo
        const i = (y * w + x) * 4;
        edge.push([data[i], data[i + 1], data[i + 2], data[i + 3]]);
      }
    if (edge.filter((p) => p[3] < 200).length > edge.length * 0.5) return { mode: "plain" };
    const opaque = edge.filter((p) => p[3] >= 200);
    const median = [0, 1, 2].map((c) => opaque.map((p) => p[c]).sort((a, b) => a - b)[Math.floor(opaque.length / 2)]);
    const near = opaque.filter((p) => Math.max(...[0, 1, 2].map((c) => Math.abs(p[c] - median[c]))) <= 14).length;
    const uniform = near >= opaque.length * 0.85;
    const lo = Math.min(...median);
    const hi = Math.max(...median);
    if (uniform && lo >= 222 && hi - lo <= 16) return { mode: "blend", gain: Math.min(1.16, 255 / lo) };
    if (uniform) return { mode: "fill", bg: `rgb(${median[0]}, ${median[1]}, ${median[2]})` };
    const c = [0, 1, 2].map((k) => Math.round(opaque.reduce((s, p) => s + p[k], 0) / opaque.length));
    return { mode: "art", bg: `rgb(${c[0]}, ${c[1]}, ${c[2]})` };
  } catch {
    return null;
  }
}

export function ProductImage({ src, alt = "", category, className = "thumb" }: { src: string | null; alt?: string; category: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  // Try reading pixels first (both image hosts allow it); if a host refuses, load the plain image.
  const [cors, setCors] = useState(true);
  const [look, setLook] = useState<PhotoLook | null>(() => (src ? looks.get(src) ?? null : null));
  const showPhoto = Boolean(src) && !failed;
  const tileStyle = look?.mode === "fill" || look?.mode === "art" ? { background: look.bg } : undefined;
  const imgStyle = look?.mode === "blend" && look.gain > 1.005 ? { filter: `brightness(${look.gain.toFixed(3)})` } : undefined;
  return (
    <div className={`${className}${showPhoto ? " has-img" : ""}${look ? ` look-${look.mode}` : ""}`} style={tileStyle}>
      {showPhoto && look?.mode === "art" && <img className="backdrop" src={src!} alt="" aria-hidden referrerPolicy="no-referrer" />}
      {showPhoto ? (
        <img
          key={cors ? "cors" : "plain"}
          crossOrigin={cors ? "anonymous" : undefined}
          src={src!}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          style={imgStyle}
          onLoad={(e) => {
            if (!cors || looks.has(src!)) return setLook(looks.get(src!) ?? null);
            const l = readLook(e.currentTarget);
            if (l) looks.set(src!, l);
            setLook(l);
          }}
          onError={() => (cors ? setCors(false) : setFailed(true))}
        />
      ) : (
        <CategoryGlyph category={category} />
      )}
    </div>
  );
}

export function ProductCardView({
  p,
  extra,
  layout = "card",
}: {
  p: Card & { off_pct?: number; regular_cents?: number | null; at_low?: boolean; basis?: "history" | "retailer" };
  extra?: React.ReactNode;
  layout?: "card" | "setup";
}) {
  const kicker = p.brand || p.category.replaceAll("-", " ");
  return (
    <Link to={`/p/${p.product_id}`} className={layout === "setup" ? "setup-card" : "card pcard"}>
      <ProductImage src={p.image_url} alt="" category={p.category} />
      <div className={layout === "setup" ? "setup-copy" : undefined}>
      <p className="kicker">{kicker}</p>
      <h3 className="name">{p.name}</h3>
      {p.variant && !p.name.includes(p.variant) && <div className="faint">{p.variant}</div>}
      <div className="row" style={{ gap: 8 }}>
        <span className="price">{money(p.best_price_cents)}</span>
        {p.regular_cents && p.off_pct && p.off_pct > 0.02 ? <span className="strike">{money(p.regular_cents)}</span> : null}
        {p.off_pct && p.off_pct > 0.02 ? <span className="pill good">-{pct(p.off_pct)}</span> : null}
      </div>
      <div className="row" style={{ gap: 6 }}>
        {p.at_low && <span className="pill good">Lowest price</span>}
        <RecPill rec={p.forecast?.recommendation} />
        {p.in_stock === false && <span className="pill bad">Out of stock</span>}
      </div>
      <div className="faint">
        {p.best_retailer}
        {p.sandbox_data ? " · simulated" : p.basis === "retailer" && p.off_pct && p.off_pct > 0.02 ? " · vs retailer's list price" : ""}
      </div>
      {extra}
      </div>
    </Link>
  );
}

export function ForecastStrip({ windows }: { windows: { start: string; end: string; p_sale: number; expected_low_cents: number | null; expected_high_cents: number | null; events: string[] }[] }) {
  return (
    <div className="weather" role="list" aria-label="Weekly chance of a sale">
      {windows.map((w) => (
        <div key={w.start} className="wx" role="listitem" title={`${shortDate(w.start)} – ${shortDate(w.end)}: ${pct(w.p_sale)} chance of a sale`}>
          <div className="wk">{shortDate(w.start)}</div>
          <div className="p">{pct(w.p_sale)}</div>
          <div className="wx-bar"><div style={{ width: `${Math.round(w.p_sale * 100)}%` }} /></div>
          <div className="rng">{money(w.expected_low_cents).replace(/\.\d\d$/, "")}–{money(w.expected_high_cents).replace(/\.\d\d$/, "")}</div>
          {w.events[0] && <div className="ev">{w.events[0].split(" /")[0]}</div>}
        </div>
      ))}
    </div>
  );
}

export function DevDataNotice() {
  return (
    <div className="notice warn">
      Simulated data: this product's prices and history come from DealWatch's sandbox market, not a real retailer.
    </div>
  );
}

/** "← Back" to the previous page, or home when the page was opened directly. */
export function BackLink({ label = "Back" }: { label?: string }) {
  const nav = useNavigate();
  return (
    <button
      className="back-link"
      onClick={() => ((window.history.state?.idx ?? 0) > 0 ? nav(-1) : nav("/"))}
      aria-label="Go back"
    >
      <span aria-hidden>←</span> {label}
    </button>
  );
}

export function Spinner() {
  return <span className="spinner" aria-label="Working" />;
}
