export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    credentials: "same-origin",
    headers: init.body ? { "content-type": "application/json" } : undefined,
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export function money(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

export function pct(n: number | null | undefined): string {
  return n == null ? "—" : `${Math.round(n * 100)}%`;
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return "";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** "Dec 1", or "Dec 1, 2025" outside the current year. */
export function shortDate(day: string): string {
  const d = new Date(`${day.slice(0, 10)}T12:00:00Z`);
  const sameYear = d.getUTCFullYear() === new Date().getUTCFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" });
}

export type ProductCard = {
  product_id: string;
  name: string;
  brand: string | null;
  variant: string | null;
  category: string;
  specs: Record<string, unknown>;
  best_price_cents: number | null;
  list_price_cents: number | null;
  image_url: string | null;
  best_retailer: string | null;
  in_stock: boolean | null;
  sandbox_data: boolean;
  forecast: { recommendation: string; p_sale_30d: number | null; headline: string } | null;
};

export const REC_LABEL: Record<string, string> = {
  buy_now: "Good time to buy",
  wait: "Consider waiting",
  fair_price: "Fair price",
  no_forecast: "Not enough history",
};
