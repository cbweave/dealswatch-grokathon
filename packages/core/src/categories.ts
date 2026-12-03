/**
 * Category attribute schemas. These define the vocabulary Grok Bot uses when it turns a
 * customer's words into a structured WatchlistSpec, and what the deterministic matcher checks.
 * New categories are added here; nothing else in the pipeline is category-specific.
 */
export type AttrType = "number" | "boolean" | "enum" | "text" | "tags";

export type AttrDef = {
  key: string;
  label: string;
  type: AttrType;
  unit?: string;
  options?: string[];
  /** For ordered enums: a higher index is "better/more". Enables >= on enums. */
  ordered?: boolean;
  help?: string;
};

export type CategoryDef = {
  key: string;
  label: string;
  aliases: string[];
  attributes: AttrDef[];
};

export const CATEGORIES: CategoryDef[] = [
  {
    key: "mouse",
    label: "Mice",
    aliases: ["mouse", "mice", "gaming mouse"],
    attributes: [
      { key: "weight_g", label: "Weight", type: "number", unit: "g" },
      { key: "wireless", label: "Wireless", type: "boolean" },
      { key: "shape", label: "Shape", type: "enum", options: ["symmetrical", "ergonomic"] },
      { key: "max_dpi", label: "Max DPI", type: "number" },
      { key: "polling_hz", label: "Max polling rate", type: "number", unit: "Hz" },
      { key: "battery_hours", label: "Battery life", type: "number", unit: "h" },
      { key: "use", label: "Use", type: "tags", options: ["gaming", "productivity", "travel"] },
    ],
  },
  {
    key: "monitor",
    label: "Monitors",
    aliases: ["monitor", "display", "screen"],
    attributes: [
      { key: "size_in", label: "Size", type: "number", unit: "in" },
      { key: "resolution", label: "Resolution", type: "enum", options: ["1080p", "1440p", "4k"], ordered: true },
      { key: "refresh_hz", label: "Refresh rate", type: "number", unit: "Hz" },
      { key: "panel", label: "Panel", type: "enum", options: ["IPS", "VA", "TN", "OLED"] },
      { key: "response_ms", label: "Response time", type: "number", unit: "ms" },
      { key: "hdr", label: "HDR tier", type: "enum", options: ["none", "HDR400", "HDR600", "True Black 400", "HDR1000"] },
    ],
  },
  {
    key: "laptop",
    label: "Laptops",
    aliases: ["laptop", "notebook"],
    attributes: [
      { key: "ram_gb", label: "Memory", type: "number", unit: "GB" },
      { key: "storage_gb", label: "Storage", type: "number", unit: "GB" },
      { key: "cpu", label: "Processor", type: "text" },
      { key: "gpu", label: "Graphics", type: "text" },
      { key: "dedicated_gpu", label: "Dedicated GPU", type: "boolean" },
      { key: "screen_in", label: "Screen size", type: "number", unit: "in" },
      { key: "weight_kg", label: "Weight", type: "number", unit: "kg" },
      { key: "os", label: "Operating system", type: "enum", options: ["Windows", "macOS", "Linux", "ChromeOS"] },
      {
        key: "use",
        label: "Suited for",
        type: "tags",
        options: ["engineering", "gaming", "creative", "office", "travel", "programming"],
        help: "Engineering means CAD/simulation capable: strong CPU, 32 GB+ RAM friendly, often a dedicated GPU.",
      },
    ],
  },
  {
    key: "gpu",
    label: "Graphics cards",
    aliases: ["graphics card", "gpu", "video card"],
    attributes: [
      { key: "chipset", label: "Chipset", type: "text" },
      { key: "vram_gb", label: "VRAM", type: "number", unit: "GB" },
      {
        key: "perf_index",
        label: "Relative performance",
        type: "number",
        help: "1440p raster performance relative to a GeForce RTX 5070 = 100. Sandbox estimate.",
      },
      { key: "tdp_w", label: "Board power", type: "number", unit: "W" },
      { key: "vendor", label: "GPU vendor", type: "enum", options: ["NVIDIA", "AMD", "Intel"] },
    ],
  },
  {
    key: "keyboard",
    label: "Keyboards",
    aliases: ["keyboard", "mechanical keyboard"],
    attributes: [
      { key: "switch_type", label: "Switch type", type: "enum", options: ["mechanical", "hall-effect", "optical", "membrane"] },
      { key: "layout", label: "Layout", type: "enum", options: ["full", "tkl", "75%", "65%", "60%"] },
      { key: "wireless", label: "Wireless", type: "boolean" },
      { key: "rapid_trigger", label: "Rapid trigger", type: "boolean" },
      { key: "hot_swap", label: "Hot-swappable", type: "boolean" },
    ],
  },
  {
    key: "headphones",
    label: "Headphones",
    aliases: ["headphones", "earbuds", "headset"],
    attributes: [
      { key: "form", label: "Form", type: "enum", options: ["over-ear", "on-ear", "in-ear"] },
      { key: "wireless", label: "Wireless", type: "boolean" },
      { key: "anc", label: "Noise cancelling", type: "boolean" },
      { key: "battery_hours", label: "Battery life", type: "number", unit: "h" },
    ],
  },
  {
    key: "video-game",
    label: "Video games",
    aliases: ["game", "video game"],
    attributes: [
      { key: "platform", label: "Platform", type: "enum", options: ["PS5", "Xbox Series", "Switch 2", "PC"] },
      { key: "genre", label: "Genre", type: "tags" },
      { key: "edition", label: "Edition", type: "text" },
    ],
  },
  {
    key: "other",
    label: "Other",
    aliases: [],
    attributes: [],
  },
];

export function categoryDef(key: string): CategoryDef | undefined {
  return CATEGORIES.find((c) => c.key === key);
}

export function attrDef(category: string, attr: string): AttrDef | undefined {
  return categoryDef(category)?.attributes.find((a) => a.key === attr);
}
