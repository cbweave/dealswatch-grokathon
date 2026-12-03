/**
 * Best-effort product name from a retailer URL, for links DealWatch can't read directly.
 * Most stores put the product name in the path (amazon.com/Logitech-G-Pro-.../dp/..., walmart.com/ip/<name>/<id>).
 */
const NOISE = new Set(["dp", "gp", "ip", "p", "site", "product", "products", "item", "items", "html", "htm", "en", "us", "shop", "buy", "pd", "c", "sku", "ref"]);

export function searchTermsFromUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const segments = url.pathname
    .split("/")
    .map((s) => decodeURIComponent(s).replace(/\.(html?|p|aspx)$/i, ""))
    .filter((s) => /[a-z]/i.test(s) && /[-_+ ]/.test(s));
  const best = segments.sort((a, b) => b.length - a.length)[0];
  if (!best) return null;
  const words = best
    .split(/[-_+ ]+/)
    .filter((w) => w && !NOISE.has(w.toLowerCase()) && !/^\d+$/.test(w) && !/^[A-Z0-9]{10}$/.test(w));
  // Brand and model usually come first; long marketing tails hurt matching.
  return words.length >= 2 ? words.slice(0, 5).join(" ") : null;
}
