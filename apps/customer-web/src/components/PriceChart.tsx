import { useMemo, useRef, useState } from "react";
import { money, shortDate } from "../api";

type Point = { day: string; price: number };
type Band = { day: string; low: number; mid: number; high: number };

const W = 760;
const H = 280;
const PAD = { l: 56, r: 16, t: 16, b: 28 };

export function PriceChart({
  history,
  band,
  target,
  low,
}: {
  history: Point[];
  band: Band[];
  target?: number | null;
  low?: number | null;
}) {
  const [range, setRange] = useState<"90" | "365" | "all">("365");
  const [hover, setHover] = useState<{ x: number; y: number; label: string; value: string; sub?: string } | null>(null);
  const ref = useRef<SVGSVGElement>(null);

  const hist = useMemo(() => {
    if (range === "all") return history;
    const days = Number(range);
    return history.slice(-days);
  }, [history, range]);

  const all = [...hist.map((p) => p.day), ...band.map((b) => b.day)];
  if (hist.length === 0) return <div className="empty">No price history recorded yet.</div>;
  const t0 = Date.parse(all[0]);
  const t1 = Date.parse(all[all.length - 1]);
  const values = [...hist.map((p) => p.price), ...band.flatMap((b) => [b.low, b.high]), ...(target ? [target] : [])];
  let vMin = Math.min(...values);
  let vMax = Math.max(...values);
  const padV = (vMax - vMin) * 0.12 || vMax * 0.1;
  vMin = Math.max(0, vMin - padV);
  vMax = vMax + padV;
  const x = (d: string) => PAD.l + ((Date.parse(d) - t0) / Math.max(1, t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - vMin) / (vMax - vMin)) * (H - PAD.t - PAD.b);

  // Step line: prices hold until they change.
  let histPath = "";
  hist.forEach((p, i) => {
    const px = x(p.day);
    const py = y(p.price);
    if (i === 0) histPath = `M${px},${py}`;
    else histPath += `H${px}V${py}`;
  });
  const lastHist = hist[hist.length - 1];
  const bandPath = band.length
    ? `M${x(lastHist.day)},${y(lastHist.price)} ` +
      band.map((b) => `L${x(b.day)},${y(b.high)}`).join(" ") +
      " " +
      [...band].reverse().map((b) => `L${x(b.day)},${y(b.low)}`).join(" ") +
      " Z"
    : "";
  const midPath = band.length ? `M${x(lastHist.day)},${y(lastHist.price)} ` + band.map((b) => `L${x(b.day)},${y(b.mid)}`).join(" ") : "";

  const ticks = niceTicks(vMin, vMax, 5);
  const xTicks = monthTicks(t0, t1);
  const todayX = x(lastHist.day);

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const svg = ref.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * W;
    const t = t0 + ((sx - PAD.l) / (W - PAD.l - PAD.r)) * (t1 - t0);
    const day = new Date(t).toISOString().slice(0, 10);
    const toPx = (v: number) => ({ x: (x(day) / W) * rect.width, y: (y(v) / H) * rect.height });
    if (day <= lastHist.day) {
      let p = hist[0];
      for (const h of hist) if (h.day <= day) p = h;
      const pos = toPx(p.price);
      setHover({ ...pos, label: shortDate(p.day), value: money(p.price) });
    } else {
      const b = band.find((bb) => bb.day >= day) ?? band[band.length - 1];
      if (!b) return setHover(null);
      const pos = toPx(b.mid);
      setHover({ ...pos, label: `${shortDate(b.day)} · forecast`, value: `likely ${money(b.low)} – ${money(b.high)}` });
    }
  }

  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}>
        <div className="legend">
          <span><i style={{ background: "var(--series-1)" }} />Lowest price (new)</span>
          {band.length > 0 && <span><i style={{ background: "var(--band)", height: 10 }} />Forecast range</span>}
          {target ? <span><i style={{ background: "var(--good)" }} />Your target</span> : null}
        </div>
        <div className="spacer" />
        <div className="seg" role="group" aria-label="History range">
          {(["90", "365", "all"] as const).map((r) => (
            <button key={r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>
              {r === "90" ? "3M" : r === "365" ? "1Y" : "All"}
            </button>
          ))}
        </div>
      </div>
      <div className="chart-wrap">
        <svg
          ref={ref}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="Price history with forecast"
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth={1} />
              <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--text-3)">
                {money(t).replace(".00", "")}
              </text>
            </g>
          ))}
          {xTicks.map((t) => (
            <text key={t} x={x(new Date(t).toISOString())} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--text-3)">
              {new Date(t).toLocaleDateString("en-US", { month: "short" })}
            </text>
          ))}
          {band.length > 0 && (
            <>
              <rect x={todayX} y={PAD.t} width={W - PAD.r - todayX} height={H - PAD.t - PAD.b} fill="var(--surface-2)" opacity={0.6} />
              <path d={bandPath} fill="var(--band)" />
              <path d={midPath} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeDasharray="5 4" />
              <line x1={todayX} x2={todayX} y1={PAD.t} y2={H - PAD.b} stroke="var(--text-3)" strokeWidth={1} strokeDasharray="2 3" />
              <text x={todayX + 6} y={PAD.t + 12} fontSize={11} fill="var(--text-2)">Forecast</text>
            </>
          )}
          {target ? (
            <g>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(target)} y2={y(target)} stroke="var(--good)" strokeWidth={1.5} strokeDasharray="6 4" />
              <text x={PAD.l + 4} y={y(target) - 5} fontSize={11} fill="var(--good)">Target {money(target)}</text>
            </g>
          ) : null}
          {low ? (
            <text x={W - PAD.r - 4} y={y(low) + 14} textAnchor="end" fontSize={11} fill="var(--text-3)">
              Low {money(low)}
            </text>
          ) : null}
          <path d={histPath} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" />
          <circle cx={todayX} cy={y(lastHist.price)} r={4.5} fill="var(--series-1)" stroke="var(--surface)" strokeWidth={2} />
          {hover && (
            <line
              x1={(hover.x / (ref.current?.getBoundingClientRect().width || W)) * W}
              x2={(hover.x / (ref.current?.getBoundingClientRect().width || W)) * W}
              y1={PAD.t}
              y2={H - PAD.b}
              stroke="var(--text-3)"
              strokeWidth={1}
            />
          )}
        </svg>
        {hover && (
          <div className="tooltip" style={{ left: hover.x, top: hover.y }}>
            <div className="faint">{hover.label}</div>
            <strong>{hover.value}</strong>
          </div>
        )}
      </div>
    </div>
  );
}

function niceTicks(lo: number, hi: number, n: number): number[] {
  const span = hi - lo;
  const raw = span / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.round(v));
  return out;
}

function monthTicks(t0: number, t1: number): number[] {
  const out: number[] = [];
  const d = new Date(t0);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const months = (t1 - t0) / (30 * 86400000);
  const every = months > 14 ? 3 : months > 7 ? 2 : 1;
  let i = 0;
  while (d.getTime() < t1) {
    if (i % every === 0) out.push(d.getTime());
    d.setUTCMonth(d.getUTCMonth() + 1);
    i++;
  }
  return out;
}
