/**
 * Predictive pricing. Deterministic and explainable; no LLM produces any number here.
 *
 * Model (v1, "sale-renewal"):
 *  1. Build a daily best-price series for the product from append-only observations
 *     (new condition, cheapest offer per day, forward-filled between observations).
 *  2. Estimate a rolling reference ("regular") price and mark sale days (>= 5% below it).
 *  3. Extract sale episodes: start, length, depth.
 *  4. Probability of a sale starting in a future window blends
 *       - an empirical renewal estimate from observed gaps between sales, conditioned on
 *         time elapsed since the last sale started, and
 *       - a smoothed Poisson rate (episodes / observed days),
 *     then applies seasonal lifts for shopping events measured from the product's own history
 *     (or a mild prior when the history does not cover that event).
 *  5. Expected sale prices come from the empirical discount-depth distribution applied to the
 *     projected reference price (which includes the product's long-run price trend).
 *  6. The recommendation compares the current price with the historical low, typical sale
 *     price and the expected saving from waiting.
 *
 * Every output carries the evidence it used and a confidence grade. With too little history
 * it returns status "insufficient_data" and only descriptive facts.
 */
import { all, get, run } from "./db.ts";
import { currentActor, currentEventId } from "./actor.ts";
import { addDays, clamp, id, median, quantile } from "./util.ts";
import { getProduct, listingsForProduct, observations, bestOffer, referencePrices } from "./repo.ts";

export const MODEL_VERSION = "sale-renewal-1";
const SALE_THRESHOLD = 0.05;
const DAY = 86_400_000;

export type DailyPoint = { day: string; price: number; synthetic: boolean };

export type SaleEpisode = { start: string; end: string; days: number; depth: number; low: number };

export type HistoryStats = {
  days_covered: number;
  observation_count: number;
  first_day: string | null;
  last_day: string | null;
  synthetic: boolean;
  current_cents: number | null;
  reference_cents: number | null;
  all_time_low_cents: number | null;
  all_time_low_day: string | null;
  high_cents: number | null;
  low_90d_cents: number | null;
  avg_price_cents: number | null;
  episodes: SaleEpisode[];
  sales_per_year: number | null;
  mean_gap_days: number | null;
  days_since_last_sale_start: number | null;
  on_sale_now: boolean;
  typical_depth: number | null;
  trend_per_year: number | null;
};

export type ForecastWindow = {
  start: string;
  end: string;
  p_sale: number;
  expected_low_cents: number | null;
  expected_high_cents: number | null;
  events: string[];
};

export type BandPoint = { day: string; low: number; mid: number; high: number };

export type Recommendation = "buy_now" | "wait" | "fair_price" | "no_forecast";

export type ForecastResult = {
  product_id: string;
  model_version: string;
  generated_at: string;
  status: "ok" | "insufficient_data";
  horizon_days: number;
  confidence: "high" | "medium" | "low" | "none";
  stats: HistoryStats;
  p_sale_30d: number | null;
  p_sale_horizon: number | null;
  expected_sale_low_cents: number | null;
  expected_sale_high_cents: number | null;
  target_price_cents: number | null;
  p_target_horizon: number | null;
  expected_saving_wait_cents: number | null;
  windows: ForecastWindow[];
  band: BandPoint[];
  recommendation: Recommendation;
  headline: string;
  evidence: string[];
  limitations: string[];
};

const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
const dayMs = (d: string) => Date.parse(`${d}T00:00:00.000Z`);

/** Cheapest new-condition offer per day, forward-filled per listing. */
export function dailySeries(productId: string, now = Date.now()): { series: DailyPoint[]; obsCount: number } {
  const listings = listingsForProduct(productId).filter((l) => l.condition === "new");
  const perListing = listings.map((l) => observations(l.id));
  const obsCount = perListing.reduce((n, o) => n + o.length, 0);
  if (obsCount === 0) return { series: [], obsCount };
  const firstDay = Math.min(...perListing.filter((o) => o.length).map((o) => dayMs(o[0].observed_at.slice(0, 10))));
  const lastDay = dayMs(dayKey(now));
  const series: DailyPoint[] = [];
  const cursors = perListing.map(() => 0);
  const lastPrice: (number | null)[] = perListing.map(() => null);
  const lastStock: (boolean | null)[] = perListing.map(() => null);
  const lastSynth: boolean[] = perListing.map(() => false);
  for (let t = firstDay; t <= lastDay; t += DAY) {
    const dk = dayKey(t);
    let best: number | null = null;
    let bestAny: number | null = null;
    let synth = false;
    perListing.forEach((obs, i) => {
      // The day's price is the lowest observed that day (a same-day sale counts), but the price
      // carried forward to later days is the last one observed.
      let dayMin: number | null = null;
      while (cursors[i] < obs.length && obs[cursors[i]].observed_at.slice(0, 10) <= dk) {
        const o = obs[cursors[i]];
        if (o.observed_at.slice(0, 10) === dk) dayMin = dayMin == null ? o.price_cents : Math.min(dayMin, o.price_cents);
        lastPrice[i] = o.price_cents;
        lastStock[i] = o.in_stock == null ? null : o.in_stock === 1;
        lastSynth[i] = o.synthetic === 1;
        cursors[i]++;
      }
      const p = dayMin ?? lastPrice[i];
      if (p == null) return;
      if (bestAny == null || p < bestAny) bestAny = p;
      if (lastStock[i] !== false && (best == null || p < best)) {
        best = p;
        synth = lastSynth[i];
      }
    });
    const price = best ?? bestAny;
    if (price != null) series.push({ day: dk, price, synthetic: synth });
  }
  return { series, obsCount };
}

function rollingReference(series: DailyPoint[]): number[] {
  // Reference price for each day: 80th percentile of the trailing 60 days. Uses only past data,
  // so a prefix of the result is valid for a prefix of the series (the backtest relies on this).
  return series.map((_, i) => quantile(series.slice(Math.max(0, i - 59), i + 1).map((p) => p.price), 0.8)!);
}

export function historyStats(series: DailyPoint[], obsCount: number): HistoryStats {
  return analyze(series, obsCount).stats;
}

function analyze(series: DailyPoint[], obsCount: number, precomputedRefs?: number[]): { stats: HistoryStats; refs: number[] } {
  const empty: HistoryStats = {
    days_covered: 0,
    observation_count: obsCount,
    first_day: null,
    last_day: null,
    synthetic: false,
    current_cents: null,
    reference_cents: null,
    all_time_low_cents: null,
    all_time_low_day: null,
    high_cents: null,
    low_90d_cents: null,
    avg_price_cents: null,
    episodes: [],
    sales_per_year: null,
    mean_gap_days: null,
    days_since_last_sale_start: null,
    on_sale_now: false,
    typical_depth: null,
    trend_per_year: null,
  };
  if (series.length === 0) return { stats: empty, refs: [] };
  const refs = precomputedRefs ?? rollingReference(series);
  const episodes: SaleEpisode[] = [];
  let open: SaleEpisode | null = null;
  series.forEach((p, i) => {
    const onSale = p.price <= refs[i] * (1 - SALE_THRESHOLD);
    if (onSale) {
      const depth = 1 - p.price / refs[i];
      if (!open) open = { start: p.day, end: p.day, days: 1, depth, low: p.price };
      else {
        open.end = p.day;
        open.days++;
        open.depth = Math.max(open.depth, depth);
        open.low = Math.min(open.low, p.price);
      }
    } else if (open) {
      episodes.push(open);
      open = null;
    }
  });
  const openEpisode = open as SaleEpisode | null;
  if (openEpisode) episodes.push(openEpisode);
  const last = series[series.length - 1];
  let low = series[0];
  for (const p of series) if (p.price < low.price) low = p;
  const days = series.length;
  const starts = episodes.map((e) => dayMs(e.start));
  const gaps = starts.slice(1).map((s, i) => (s - starts[i]) / DAY);
  const recent = series.slice(-180);
  const refRecent = refs.slice(-180);
  let trend: number | null = null;
  if (recent.length >= 60) {
    const a = median(refRecent.slice(0, 30))!;
    const b = median(refRecent.slice(-30))!;
    const spanYears = (recent.length - 30) / 365;
    trend = a > 0 ? (b / a - 1) / spanYears : null;
  }
  const stats: HistoryStats = {
    days_covered: days,
    observation_count: obsCount,
    first_day: series[0].day,
    last_day: last.day,
    synthetic: series.some((p) => p.synthetic),
    current_cents: last.price,
    reference_cents: Math.round(refs[refs.length - 1]),
    all_time_low_cents: low.price,
    all_time_low_day: low.day,
    high_cents: Math.max(...series.map((p) => p.price)),
    low_90d_cents: Math.min(...series.slice(-90).map((p) => p.price)),
    avg_price_cents: Math.round(series.reduce((n, p) => n + p.price, 0) / days),
    episodes,
    sales_per_year: days >= 60 ? (episodes.length / days) * 365 : null,
    mean_gap_days: gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : null,
    days_since_last_sale_start: starts.length ? (dayMs(last.day) - starts[starts.length - 1]) / DAY : null,
    on_sale_now: last.price <= refs[refs.length - 1] * (1 - SALE_THRESHOLD),
    typical_depth: episodes.length ? median(episodes.map((e) => e.depth)) : null,
    trend_per_year: trend,
  };
  return { stats, refs };
}

// Seasonal shopping events (US). Each returns [startDay, endDay] for a year.
type SeasonalEvent = { key: string; label: string; range: (y: number) => [string, string] };

function nthWeekday(y: number, month: number, weekday: number, n: number): number {
  const first = new Date(Date.UTC(y, month, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return Date.UTC(y, month, 1 + offset + (n - 1) * 7);
}
function lastWeekday(y: number, month: number, weekday: number): number {
  const last = new Date(Date.UTC(y, month + 1, 0));
  const offset = (last.getUTCDay() - weekday + 7) % 7;
  return last.getTime() - offset * DAY;
}

export const SEASONAL_EVENTS: SeasonalEvent[] = [
  {
    key: "black-friday",
    label: "Black Friday / Cyber Monday",
    range: (y) => {
      const thanksgiving = nthWeekday(y, 10, 4, 4);
      return [dayKey(thanksgiving - 7 * DAY), dayKey(thanksgiving + 5 * DAY)];
    },
  },
  { key: "holiday", label: "Holiday sales", range: (y) => [`${y}-12-15`, `${y}-12-31`] },
  { key: "summer-prime", label: "Mid-July retailer sales", range: (y) => [`${y}-07-08`, `${y}-07-17`] },
  { key: "october-deals", label: "October deal days", range: (y) => [`${y}-10-06`, `${y}-10-12`] },
  {
    key: "back-to-school",
    label: "Back to school",
    range: (y) => [`${y}-07-25`, `${y}-08-20`],
  },
  {
    key: "presidents-day",
    label: "Presidents' Day",
    range: (y) => {
      const d = nthWeekday(y, 1, 1, 3);
      return [dayKey(d - 3 * DAY), dayKey(d + 1 * DAY)];
    },
  },
  {
    key: "memorial-day",
    label: "Memorial Day",
    range: (y) => {
      const d = lastWeekday(y, 4, 1);
      return [dayKey(d - 4 * DAY), dayKey(d + 1 * DAY)];
    },
  },
];

function eventsOverlapping(start: string, end: string): { ev: SeasonalEvent; from: string; to: string }[] {
  const out: { ev: SeasonalEvent; from: string; to: string }[] = [];
  const y0 = Number(start.slice(0, 4));
  for (const y of [y0 - 1, y0, y0 + 1]) {
    for (const ev of SEASONAL_EVENTS) {
      const [a, b] = ev.range(y);
      if (a <= end && b >= start) out.push({ ev, from: a, to: b });
    }
  }
  return out;
}

type Lift = { lift: number; observed: boolean; rate: number | null };

/** Measured lift per event: sale-day rate during past occurrences vs overall sale-day rate (memoized). */
function liftTable(series: DailyPoint[], refs: number[]): (ev: SeasonalEvent) => Lift {
  const onSale = series.map((p, i) => p.price <= refs[i] * (1 - SALE_THRESHOLD));
  const overall = onSale.filter(Boolean).length / Math.max(1, onSale.length);
  const years = [...new Set(series.map((p) => Number(p.day.slice(0, 4))))];
  const memo = new Map<string, Lift>();
  return (ev) => {
    let out = memo.get(ev.key);
    if (out) return out;
    let inDays = 0;
    let inSale = 0;
    for (const y of years) {
      const [a, b] = ev.range(y);
      series.forEach((p, i) => {
        if (p.day >= a && p.day <= b) {
          inDays++;
          if (onSale[i]) inSale++;
        }
      });
    }
    if (inDays < 3) out = { lift: 1.4, observed: false, rate: null };
    else {
      const rate = (inSale + 0.5) / (inDays + 1);
      out = { lift: clamp(rate / Math.max(overall, 0.03), 0.5, 3), observed: true, rate };
    }
    memo.set(ev.key, out);
    return out;
  };
}

function renewalProb(gaps: number[], elapsed: number, from: number, to: number): number | null {
  // P(next start in (elapsed+from, elapsed+to] | gap > elapsed), empirical.
  const alive = gaps.filter((g) => g > elapsed);
  if (alive.length < 2) return null;
  const hit = alive.filter((g) => g > elapsed + from && g <= elapsed + to).length;
  return (hit + 0.25) / (alive.length + 0.5);
}

type Week = { from: number; to: number; start: string; end: string; p: number; events: string[] };

/**
 * When will the next sale start? Weekly probabilities blending an empirical renewal estimate
 * (conditioned on time since the last sale) with a smoothed Poisson rate, lifted for seasonal
 * events by the lift measured in this product's own history. A sale in progress counts for the
 * weeks it likely still covers.
 */
function saleTiming(series: DailyPoint[], refs: number[], stats: HistoryStats, now: number, horizon: number) {
  const episodes = stats.episodes;
  const starts = episodes.map((e) => dayMs(e.start));
  const gaps = starts.slice(1).map((s, i) => (s - starts[i]) / DAY);
  const elapsed = stats.days_since_last_sale_start ?? stats.days_covered;
  const poissonRate = (episodes.length + 0.5) / (stats.days_covered + 60); // weak prior: ~1 sale / 120 days
  const wRenewal = clamp(gaps.length / 8, 0, 0.75);
  const meanDur = episodes.length ? episodes.reduce((n, e) => n + e.days, 0) / episodes.length : 5;
  const lift = liftTable(series, refs);
  const today = dayKey(now);
  const weeks: Week[] = [];
  let pNone = 1;
  let pNone30 = 1;
  for (let from = 0; from < horizon; from += 7) {
    const to = Math.min(horizon, from + 7);
    const start = addDays(today, from).slice(0, 10);
    const end = addDays(today, to - 1).slice(0, 10);
    const pPois = 1 - Math.exp(-poissonRate * (to - from));
    const pRen = renewalProb(gaps, elapsed, from, to);
    let p = pRen == null ? pPois : wRenewal * pRen + (1 - wRenewal) * pPois;
    const evs = eventsOverlapping(start, end);
    const l = Math.max(1, ...evs.map(({ ev }) => lift(ev).lift));
    p = clamp(1 - Math.pow(1 - p, l), 0.01, 0.97);
    if (stats.on_sale_now && from < meanDur) p = Math.max(p, clamp(1 - from / Math.max(meanDur, 1), 0.3, 0.95));
    pNone *= 1 - p;
    if (to <= 30) pNone30 *= 1 - p;
    else if (from < 30) pNone30 *= 1 - p * ((30 - from) / (to - from));
    weeks.push({ from, to, start, end, p, events: [...new Set(evs.map((e) => e.ev.label))] });
  }
  return { weeks, lift, pHorizon: 1 - pNone, p30: 1 - pNone30 };
}

export function computeForecast(
  productId: string,
  opts: { horizonDays?: number; targetCents?: number | null; now?: number } = {},
): ForecastResult {
  const now = opts.now ?? Date.now();
  const horizon = opts.horizonDays ?? 56;
  const { series, obsCount } = dailySeries(productId, now);
  const { stats, refs } = analyze(series, obsCount);
  const generated_at = new Date(now).toISOString();
  const target = opts.targetCents ?? null;
  const evidence: string[] = [];
  const limitations: string[] = [];
  const offer = bestOffer(productId);
  const current = offer?.current_price_cents ?? stats.current_cents;
  if (stats.synthetic) limitations.push("History is simulated development data from the sandbox market.");
  // All-time low reported by an outside price tracker (e.g. CheapShark for PC games).
  const outsideLow = referencePrices(productId).find((r) => r.kind === "all_time_low");
  const outsideLowText = outsideLow
    ? `Lowest price ever across stores: ${fmt(outsideLow.price_cents)}${outsideLow.observed_on ? ` (${outsideLow.observed_on})` : ""}, per ${outsideLow.source === "cheapshark" ? "CheapShark" : outsideLow.source}.`
    : null;

  const base: ForecastResult = {
    product_id: productId,
    model_version: MODEL_VERSION,
    generated_at,
    status: "insufficient_data",
    horizon_days: horizon,
    confidence: "none",
    stats,
    p_sale_30d: null,
    p_sale_horizon: null,
    expected_sale_low_cents: null,
    expected_sale_high_cents: null,
    target_price_cents: target,
    p_target_horizon: target != null && current != null && current <= target ? 1 : null,
    expected_saving_wait_cents: null,
    windows: [],
    band: [],
    recommendation: "no_forecast",
    headline: "",
    evidence,
    limitations,
  };

  if (stats.days_covered < 21 || obsCount < 3) {
    base.headline =
      stats.days_covered === 0
        ? "No price history yet. DealWatch has started recording prices for this product."
        : `Only ${stats.days_covered} day${stats.days_covered === 1 ? "" : "s"} of price history. Forecasts start after 3 weeks of tracking.`;
    if (stats.all_time_low_cents != null && current != null) {
      evidence.push(`Lowest price recorded so far: ${fmt(stats.all_time_low_cents)}.`);
    }
    limitations.push("Not enough history to estimate sale frequency or depth.");
    if (outsideLowText) evidence.push(outsideLowText);
    if (outsideLow && current != null && current <= outsideLow.price_cents * 1.02) {
      base.recommendation = "buy_now";
      base.headline = `${fmt(current)} matches the lowest price this has ever sold for. Good time to buy.`;
    }
    return base;
  }

  const ref = stats.reference_cents!;
  const episodes = stats.episodes;
  const depths = episodes.map((e) => e.depth);
  const depthQ = (q: number) => (depths.length ? quantile(depths, q)! : 0.1);
  const trend = stats.trend_per_year ?? 0;
  const refAt = (daysAhead: number) => ref * (1 + clamp(trend, -0.5, 0.2) * (daysAhead / 365));
  const meanDur = episodes.length ? episodes.reduce((n, e) => n + e.days, 0) / episodes.length : 5;
  const { weeks, lift, pHorizon, p30 } = saleTiming(series, refs, stats, now, horizon);
  const windows: ForecastWindow[] = weeks.map((w) => {
    const r = refAt((w.from + w.to) / 2);
    return {
      start: w.start,
      end: w.end,
      p_sale: round3(w.p),
      expected_low_cents: Math.round(r * (1 - depthQ(0.75))),
      expected_high_cents: Math.round(r * (1 - depthQ(0.25))),
      events: w.events,
    };
  });
  const saleLow = Math.round(refAt(30) * (1 - depthQ(0.75)));
  const saleHigh = Math.round(refAt(30) * (1 - depthQ(0.25)));
  const typicalSale = Math.round(refAt(30) * (1 - (stats.typical_depth ?? 0.1)));

  // Price band for the chart: daily, using the chance a sale is active that day.
  const today = dayKey(now);
  const band: BandPoint[] = [];
  for (let d = 1; d <= horizon; d++) {
    const w = windows[Math.floor((d - 1) / 7)];
    const dailyP = 1 - Math.pow(1 - w.p_sale, 1 / 7);
    const pActive = clamp(dailyP * meanDur, 0, 1);
    const r = refAt(d);
    const deepLow = r * (1 - depthQ(0.9));
    const mid = pActive >= 0.5 ? r * (1 - depthQ(0.5)) : r * (1 - depthQ(0.5) * pActive);
    band.push({
      day: addDays(today, d).slice(0, 10),
      low: Math.round(pActive >= 0.08 ? deepLow : r * (1 - depthQ(0.25) * pActive * 4)),
      mid: Math.round(mid),
      high: Math.round(Math.max(r, current ?? r)),
    });
  }

  // Target price
  let pTarget: number | null = null;
  if (target != null && current != null) {
    if (current <= target) pTarget = 1;
    else {
      const needDepth = 1 - target / refAt(horizon / 2);
      const deeper = depths.filter((d) => d >= needDepth).length;
      const pDepth = depths.length ? (deeper + 0.25) / (depths.length + 1) : needDepth <= 0.1 ? 0.3 : 0.05;
      pTarget = clamp(needDepth <= 0 ? pHorizon : pHorizon * pDepth, 0.01, 0.97);
      if (depths.length && needDepth > Math.max(...depths) * 1.1) {
        evidence.push(`Reaching ${fmt(target)} needs a ${pct(needDepth)} discount; the deepest observed was ${pct(Math.max(...depths))}.`);
      }
    }
  }

  // Confidence
  const confidence: ForecastResult["confidence"] =
    stats.days_covered >= 180 && episodes.length >= 4 && obsCount >= 30
      ? "high"
      : stats.days_covered >= 60 && episodes.length >= 2
        ? "medium"
        : "low";
  if (confidence === "low") limitations.push("Few past sales observed, so timing estimates are rough.");

  // Evidence
  if (episodes.length) {
    evidence.push(
      `${episodes.length} sale${episodes.length === 1 ? "" : "s"} in the last ${Math.round(stats.days_covered)} days` +
        (stats.mean_gap_days ? `, about every ${Math.round(stats.mean_gap_days)} days.` : "."),
    );
    evidence.push(`Typical sale: ${pct(stats.typical_depth ?? 0)} off the regular ${fmt(ref)} (≈ ${fmt(typicalSale)}).`);
  } else {
    evidence.push(`No sales observed in ${stats.days_covered} days of history.`);
  }
  if (stats.all_time_low_cents != null) evidence.push(`Lowest recorded price: ${fmt(stats.all_time_low_cents)} on ${stats.all_time_low_day}.`);
  if (outsideLowText) evidence.push(outsideLowText);
  if (stats.days_since_last_sale_start != null && !stats.on_sale_now)
    evidence.push(`The last sale started ${Math.round(stats.days_since_last_sale_start)} days ago.`);
  if (stats.on_sale_now && current != null) evidence.push(`On sale now: ${pct(1 - current / ref)} below its regular price.`);
  if (Math.abs(trend) >= 0.04) evidence.push(`Regular price trend: ${trend < 0 ? "falling" : "rising"} about ${pct(Math.abs(trend))} per year.`);
  const seen = new Set<string>();
  for (const w of windows)
    for (const label of w.events) {
      if (seen.has(label)) continue;
      seen.add(label);
      const ev = SEASONAL_EVENTS.find((e) => e.label === label)!;
      const l = lift(ev);
      evidence.push(
        l.observed
          ? `${label} is in this forecast window; this product was on sale ${pct(l.rate ?? 0)} of those days last time.`
          : `${label} is in this forecast window; no history for this product during it, so a modest lift is assumed.`,
      );
    }

  // Recommendation
  let recommendation: Recommendation;
  let headline: string;
  const saving = current != null ? Math.max(0, current - typicalSale) * p30 : null;
  const nearLow = current != null && stats.all_time_low_cents != null && current <= stats.all_time_low_cents * 1.02;
  if (current == null) {
    recommendation = "no_forecast";
    headline = "No current price available.";
  } else if (nearLow) {
    recommendation = "buy_now";
    headline = `${fmt(current)} is at or near the lowest price recorded. Good time to buy.`;
  } else if (stats.on_sale_now && current <= typicalSale * 1.03) {
    recommendation = "buy_now";
    headline = `On sale now at a typical sale price. Deeper drops are uncommon.`;
  } else if (p30 >= 0.45 && saving != null && saving >= current * 0.06) {
    recommendation = "wait";
    headline = `${pct(p30)} chance of a sale in the next 30 days, typically around ${fmt(typicalSale)}.`;
  } else if (saving != null && saving < current * 0.03) {
    recommendation = "fair_price";
    headline = `Fair price. Waiting is unlikely to save much (expected ≈ ${fmt(Math.round(saving))}).`;
  } else if (stats.on_sale_now) {
    recommendation = "fair_price";
    headline = `On sale (${pct(1 - current / ref)} off), but it's often been cheaper: typical sale ≈ ${fmt(typicalSale)}.`;
  } else {
    recommendation = "fair_price";
    headline = `Regular price. ${pct(pHorizon)} chance of a sale in the next ${Math.round(horizon / 7)} weeks.`;
  }

  return {
    ...base,
    status: "ok",
    confidence,
    p_sale_30d: round3(p30),
    p_sale_horizon: round3(pHorizon),
    expected_sale_low_cents: saleLow,
    expected_sale_high_cents: saleHigh,
    p_target_horizon: pTarget == null ? null : round3(pTarget),
    expected_saving_wait_cents: saving == null ? null : Math.round(saving),
    windows,
    band,
    recommendation,
    headline,
  };
}

/** Compute and store a forecast. Returns the stored id and result. */
export function generateForecast(
  productId: string,
  opts: { targetCents?: number | null; eventId?: string | null } = {},
): { id: string; forecast: ForecastResult; previous: StoredForecast | null } {
  if (!getProduct(productId)) throw new Error(`Unknown product ${productId}`);
  const previous = latestForecast(productId);
  const f = computeForecast(productId, { targetCents: opts.targetCents });
  const fid = id("fct");
  const offer = bestOffer(productId);
  run(
    `INSERT INTO forecasts (id, product_id, listing_id, generated_at, horizon_days, model_version, status, price_at_generation_cents,
       p_sale_30d, expected_low_cents, expected_high_cents, recommendation, headline, confidence, payload, event_id, actor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    fid,
    productId,
    offer?.id ?? null,
    f.generated_at,
    f.horizon_days,
    f.model_version,
    f.status,
    offer?.current_price_cents ?? f.stats.current_cents,
    f.p_sale_30d,
    f.expected_sale_low_cents,
    f.expected_sale_high_cents,
    f.recommendation,
    f.headline,
    f.confidence,
    JSON.stringify(f),
    opts.eventId ?? currentEventId(),
    currentActor(),
  );
  return { id: fid, forecast: f, previous };
}

export type StoredForecast = {
  id: string;
  product_id: string;
  generated_at: string;
  status: string;
  recommendation: string | null;
  p_sale_30d: number | null;
  price_at_generation_cents: number | null;
  actor: string;
  forecast: ForecastResult;
  evaluation: ForecastEvaluation | null;
};

export type ForecastBrief = { recommendation: string; p_sale_30d: number | null; generated_at: string; headline: string };

/** Latest forecast's headline numbers without parsing its full payload (for lists and cards). */
export function forecastBrief(productId: string): ForecastBrief | null {
  return (
    get<ForecastBrief>(
      "SELECT recommendation, p_sale_30d, generated_at, headline FROM forecasts WHERE product_id = ? ORDER BY generated_at DESC LIMIT 1",
      productId,
    ) ?? null
  );
}

export function latestForecast(productId: string): StoredForecast | null {
  const r = get<Record<string, unknown>>("SELECT * FROM forecasts WHERE product_id = ? ORDER BY generated_at DESC LIMIT 1", productId);
  return r ? mapStored(r) : null;
}

function mapStored(r: Record<string, unknown>): StoredForecast {
  return {
    id: r.id as string,
    product_id: r.product_id as string,
    generated_at: r.generated_at as string,
    status: r.status as string,
    recommendation: r.recommendation as string | null,
    p_sale_30d: r.p_sale_30d as number | null,
    price_at_generation_cents: r.price_at_generation_cents as number | null,
    actor: r.actor as string,
    forecast: JSON.parse(r.payload as string),
    evaluation: r.evaluation ? JSON.parse(r.evaluation as string) : null,
  };
}

export type ForecastEvaluation = {
  evaluated_at: string;
  window_days: number;
  sale_occurred: boolean;
  min_price_cents: number | null;
  predicted_p_sale_30d: number;
  brier: number;
  price_within_expected_range: boolean | null;
};

/** Score stored forecasts whose 30-day window has passed against what actually happened. */
export function evaluateDueForecasts(now = Date.now()): number {
  const due = all<Record<string, unknown>>(
    `SELECT * FROM forecasts WHERE status = 'ok' AND evaluated_at IS NULL AND generated_at <= ? ORDER BY generated_at LIMIT 200`,
    new Date(now - 30 * DAY).toISOString(),
  );
  let n = 0;
  for (const r of due) {
    const f = mapStored(r);
    const start = f.generated_at.slice(0, 10);
    const end = addDays(f.generated_at, 30).slice(0, 10);
    const { series } = dailySeries(f.product_id, dayMs(end));
    const windowPts = series.filter((p) => p.day > start && p.day <= end);
    if (windowPts.length < 20) continue;
    const ref = f.forecast.stats.reference_cents ?? 0;
    const minPrice = Math.min(...windowPts.map((p) => p.price));
    const sale = minPrice <= ref * (1 - SALE_THRESHOLD);
    const p = f.p_sale_30d ?? 0;
    const ev: ForecastEvaluation = {
      evaluated_at: new Date(now).toISOString(),
      window_days: 30,
      sale_occurred: sale,
      min_price_cents: minPrice,
      predicted_p_sale_30d: p,
      brier: round3((p - (sale ? 1 : 0)) ** 2),
      price_within_expected_range:
        sale && f.forecast.expected_sale_low_cents != null && f.forecast.expected_sale_high_cents != null
          ? minPrice >= f.forecast.expected_sale_low_cents * 0.95 && minPrice <= f.forecast.expected_sale_high_cents * 1.05
          : null,
    };
    run("UPDATE forecasts SET evaluated_at = ?, evaluation = ? WHERE id = ?", ev.evaluated_at, JSON.stringify(ev), f.id);
    n++;
  }
  return n;
}

/**
 * Backtest: replay the model at past dates using only data available then and score it.
 * Used to report model quality before live forecasts have matured.
 */
export function backtest(productId: string, opts: { stepDays?: number; now?: number } = {}): {
  points: { asOf: string; p30: number; sale: boolean }[];
  brier: number | null;
  baseRate: number | null;
} {
  const now = opts.now ?? Date.now();
  const { series } = dailySeries(productId, now);
  if (series.length < 120) return { points: [], brier: null, baseRate: null };
  const step = opts.stepDays ?? 14;
  const points: { asOf: string; p30: number; sale: boolean }[] = [];
  const allRefs = rollingReference(series);
  for (let i = 90; i + 30 < series.length; i += step) {
    const asOf = dayMs(series[i].day);
    const past = series.slice(0, i + 1);
    const { stats, refs } = analyze(past, past.length, allRefs.slice(0, i + 1));
    if (stats.days_covered < 21) continue;
    const f = round3(saleTiming(past, refs, stats, asOf, 30).p30);
    const ref = stats.reference_cents!;
    const future = series.slice(i + 1, i + 31);
    const sale = future.some((p) => p.price <= ref * (1 - SALE_THRESHOLD));
    points.push({ asOf: series[i].day, p30: f, sale });
  }
  if (!points.length) return { points, brier: null, baseRate: null };
  const brier = points.reduce((n, p) => n + (p.p30 - (p.sale ? 1 : 0)) ** 2, 0) / points.length;
  return { points, brier: round3(brier), baseRate: round3(points.filter((p) => p.sale).length / points.length) };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}
function fmt(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
