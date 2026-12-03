/**
 * Category detection and spec extraction from retailer text (title, variant, description).
 * Only values the text states are extracted; nothing is inferred. Grok Bot reviews and corrects
 * specs with update_product_specs.
 */
import type { SpecValue } from "../types.ts";

const ACCESSORY =
  /\bkeycaps?\b|\bswitches\b|switch (tester|puller|opener)|\bcables?\b|\bcords?\b|\bskates?\b|grip ?tapes?|\bgrips?\b|\bdongle\b|mouse ?pad|desk ?mat|\bmat\b|wrist ?rest|stabili[sz]ers?|\bbungee\b|\breceiver\b|replacement|\bspare\b|gift ?card|sticker|\bpcb\b|\bknob\b|\bplate\b|carrying|\bbag\b|backpack|\blube\b|^custom (mice|mouse)\b|\bcase\b(?!.*keyboard)|\bcovers?\b|siding|open source|design files|\bkey ?pad\b|numpad|macro ?pad|\bkit\b(?!.*keyboard)|\bfeet\b|ear ?pads?|reservation|\bdeposit\b|test product|\bsale \d{4}\b|bracelet|\bbundle\b|\bcombo\b|microphone|\bmic\b|\bstand\b|\bmount\b|warranty|protection plan|mystery box|keychain|bottle opener|\bmagnet\b|\bhousing\b|\bplates\b|\bcases\b|hard ?shell|neckband|left and right earbuds|\b(left|right) earbud\b|charging case|^soundcore[ -]care\b|\bgift\b|\bposter\b|\bt-?shirt\b|\bhoodie\b|\bmerch\b/i;

/** Accessories, merchandise and other things that aren't the product types DealWatch compares. */
export function isAccessoryName(name: string): boolean {
  return ACCESSORY.test(name);
}

export function categorize(...texts: (string | null | undefined)[]): string {
  const t = texts.filter(Boolean).join(" ").toLowerCase();
  const name = (texts[0] ?? "").toLowerCase();
  if (ACCESSORY.test(name)) return "other";
  if (/laptop|notebook/.test(name)) return "laptop";
  if (/\bmonitor\b/.test(name)) return "monitor";
  if (/headset|headphone|earbud|earphone/.test(t)) return "headphones";
  if (/\bmouse\b|\bmice\b/.test(t)) return "mouse";
  if (/keyboard/.test(t)) return "keyboard";
  if (/graphics card|geforce rtx \d{4}(?! laptop)|radeon rx \d{4}/.test(name)) return "gpu";
  return "other";
}

export function stripHtml(html: string | null | undefined): string {
  return (html ?? "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function firstNumber(text: string, re: RegExp, lo: number, hi: number): number | null {
  for (const m of text.matchAll(re)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (n >= lo && n <= hi) return n;
  }
  return null;
}

export function extractSpecs(category: string, title: string, description = ""): Record<string, SpecValue> {
  const head = title.toLowerCase();
  const t = `${title} ${description}`.toLowerCase();
  const specs: Record<string, SpecValue> = {};
  const wireless = /wireless|2\.4\s?g(hz)?\b|tri-mode|bluetooth/.test(head) ? true : /\bwired\b/.test(head) ? false : null;
  if (category === "mouse") {
    const w = firstNumber(t, /(\d{2,3}(?:\.\d+)?)\s?(?:±\s?\d+\s?)?(?:g|grams)\b/g, 25, 200);
    if (w != null) specs.weight_g = w;
    if (wireless != null) specs.wireless = wireless;
    else if (/wireless|2\.4\s?ghz|tri-mode/.test(t)) specs.wireless = true;
    const k = t.match(/\b(8|4|2|1)\s?k\s?(?:hz|polling)/);
    if (k) specs.polling_hz = Number(k[1]) * 1000;
    if (/ergonomic|\bergo\b/.test(t)) specs.shape = "ergonomic";
    else if (/symmetric/.test(t)) specs.shape = "symmetrical";
    if (/gaming|esports|e-sports/.test(t)) specs.use = ["gaming"];
  } else if (category === "keyboard") {
    if (/\bhe\b|hall[\s-]?effect|magnetic/.test(head)) specs.switch_type = "hall-effect";
    else if (/optical/.test(head)) specs.switch_type = "optical";
    else if (/mechanical|hot-?swap|gateron|cherry|switch/.test(t)) specs.switch_type = "mechanical";
    const pct = head.match(/\b(60|65|75)\s?%/) ?? t.match(/\b(60|65|75)\s?%\s?layout/);
    if (pct) specs.layout = `${pct[1]}%`;
    else if (/\btkl\b|tenkeyless|\b80\s?%/.test(t)) specs.layout = "tkl";
    else if (/full[\s-]?size|\b100\s?%|\b96\s?%/.test(head)) specs.layout = "full";
    if (wireless != null) specs.wireless = wireless;
    if (/rapid trigger/.test(t) || specs.switch_type === "hall-effect") specs.rapid_trigger = true;
    if (/hot-?swap/.test(t)) specs.hot_swap = true;
  } else if (category === "monitor") {
    const size = head.match(/(\d{2}(?:\.\d)?)\s?(?:inch|in\b|"|”)/);
    if (size) specs.size_in = Number(size[1]);
    if (/\buhd\b|\b4k\b|2160p/.test(head)) specs.resolution = "4k";
    else if (/\bqhd\b|1440p|2560\s?x\s?1440/.test(head)) specs.resolution = "1440p";
    else if (/\bfhd\b|1080p|1920\s?x\s?1080/.test(head)) specs.resolution = "1080p";
    const hz = [...head.matchAll(/(\d{2,3})\s?hz/g)].map((m) => Number(m[1]));
    if (hz.length) specs.refresh_hz = Math.max(...hz);
    if (/oled/.test(head)) specs.panel = "OLED";
    else if (/\bips\b/.test(head)) specs.panel = "IPS";
    else if (/\bva\b/.test(head)) specs.panel = "VA";
  } else if (category === "laptop") {
    const ram = head.match(/(\d{1,3})\s?gb\s?(?:ddr\d\s?)?ram/) ?? head.match(/(\d{1,3})\s?gb\s?(?:ddr\d|lpddr\d)/);
    if (ram) specs.ram_gb = Number(ram[1]);
    const ssd = head.match(/(\d{1,4})\s?(tb|gb)\s?(?:pcie\s?)?(?:ssd|storage|nvme)/) ?? head.match(/(\d)\s?tb\b/);
    if (ssd) specs.storage_gb = Number(ssd[1]) * (/tb/.test(ssd[2] ?? "tb") ? 1000 : 1);
    const screen = head.match(/(\d{2}(?:\.\d)?)\s?(?:inch|in\b|"|”)/);
    if (screen) specs.screen_in = Number(screen[1]);
    const cpu = title.match(/(Intel®?\s?Core™?\s?(?:Ultra\s)?[i\d][\w-]*|AMD Ryzen™?\s?(?:AI\s)?\d[\w-]*|Apple M\d\w*)/i);
    if (cpu) specs.cpu = cpu[1].replace(/[®™]/g, "");
    const gpu = title.match(/((?:NVIDIA®?\s?)?GeForce\s?RTX™?\s?\d{4}\w*|Radeon™?\s?RX\s?\d{4}\w*)/i);
    if (gpu) {
      specs.gpu = gpu[1].replace(/[®™]/g, "");
      specs.dedicated_gpu = true;
    }
    if (/windows/.test(head)) specs.os = "Windows";
    if (/gaming/.test(head)) specs.use = ["gaming"];
  } else if (category === "headphones") {
    if (/noise[\s-]?cancel|\banc\b/.test(t)) specs.anc = true;
    if (wireless != null) specs.wireless = wireless;
    if (/earbud|in-ear|true wireless/.test(t)) specs.form = "in-ear";
    else if (/over-ear|over ear|headset/.test(t)) specs.form = "over-ear";
  }
  return specs;
}
