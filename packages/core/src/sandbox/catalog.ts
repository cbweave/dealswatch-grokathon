/**
 * DEVELOPMENT DATA. Sandbox catalog for the simulated market.
 *
 * Product names refer to real products so the catalog is realistic to browse, but the
 * specs are approximate and every price is simulated. Retailers are fictional. All rows
 * created from this file carry is_sandbox = 1 and every price observation is flagged
 * synthetic, and the applications label them as development data.
 */
import type { SpecValue } from "../types.ts";

export type SaleBehavior = {
  /** Mean days between sales. */
  every: number;
  /** Discount depth range as fractions of the regular price. */
  depth: [number, number];
  /** Sale duration range in days. */
  dur: [number, number];
  /** How strongly the product joins seasonal events (0..1). */
  seasonal: number;
  /** Regular-price decline per year as a fraction (product aging). */
  decline: number;
};

export type SandboxProduct = {
  sku: string;
  family: string;
  name: string;
  brand: string;
  model: string;
  variant?: string;
  category: string;
  specs: Record<string, SpecValue>;
  msrp: number; // dollars
  sale: SaleBehavior;
  released_on: string;
  /** Not yet on the market at seed time; the monitor discovers it this many hours later. */
  launchAfterHours?: number;
  /** Price history days available (newer products have less). Defaults to 365. */
  historyDays?: number;
  refurb?: boolean;
};

export const SANDBOX_RETAILERS = [
  { id: "ret_northwind", name: "Northwind Electronics", domain: "northwind.sandbox.dealwatch.dev", bias: 1.0 },
  { id: "ret_contoso", name: "Contoso Market", domain: "contoso.sandbox.dealwatch.dev", bias: 1.02 },
  { id: "ret_fabrikam", name: "Fabrikam Outlet", domain: "fabrikam.sandbox.dealwatch.dev", bias: 0.98 },
] as const;

const FREQUENT: SaleBehavior = { every: 35, depth: [0.12, 0.3], dur: [3, 9], seasonal: 0.9, decline: 0.06 };
const OCCASIONAL: SaleBehavior = { every: 70, depth: [0.08, 0.2], dur: [3, 7], seasonal: 0.8, decline: 0.04 };
const RARE: SaleBehavior = { every: 140, depth: [0.05, 0.12], dur: [2, 5], seasonal: 0.5, decline: 0.02 };
const GPU: SaleBehavior = { every: 50, depth: [0.05, 0.14], dur: [2, 6], seasonal: 0.6, decline: 0.08 };

export const SANDBOX_PRODUCTS: SandboxProduct[] = [
  // Mice
  { sku: "LGT-GPXSL2-BLK", family: "logitech-g-pro-x-superlight-2", name: "Logitech G Pro X Superlight 2", brand: "Logitech", model: "G Pro X Superlight 2", variant: "Black", category: "mouse", specs: { weight_g: 60, wireless: true, shape: "symmetrical", max_dpi: 32000, polling_hz: 2000, battery_hours: 95, use: ["gaming"] }, msrp: 159, sale: FREQUENT, released_on: "2023-09-20" },
  { sku: "LGT-GPXSL2-WHT", family: "logitech-g-pro-x-superlight-2", name: "Logitech G Pro X Superlight 2", brand: "Logitech", model: "G Pro X Superlight 2", variant: "White", category: "mouse", specs: { weight_g: 60, wireless: true, shape: "symmetrical", max_dpi: 32000, polling_hz: 2000, battery_hours: 95, use: ["gaming"] }, msrp: 159, sale: FREQUENT, released_on: "2023-09-20" },
  { sku: "RZR-VIPV3P", family: "razer-viper-v3-pro", name: "Razer Viper V3 Pro", brand: "Razer", model: "Viper V3 Pro", variant: "Black", category: "mouse", specs: { weight_g: 54, wireless: true, shape: "symmetrical", max_dpi: 35000, polling_hz: 8000, battery_hours: 95, use: ["gaming"] }, msrp: 159, sale: FREQUENT, released_on: "2024-04-23" },
  { sku: "RZR-DAV3P", family: "razer-deathadder-v3-pro", name: "Razer DeathAdder V3 Pro", brand: "Razer", model: "DeathAdder V3 Pro", variant: "Black", category: "mouse", specs: { weight_g: 63, wireless: true, shape: "ergonomic", max_dpi: 30000, polling_hz: 4000, battery_hours: 90, use: ["gaming"] }, msrp: 149, sale: FREQUENT, released_on: "2022-08-30" },
  { sku: "PLS-X2V2-MINI", family: "pulsar-x2-v2", name: "Pulsar X2 V2 Mini", brand: "Pulsar", model: "X2 V2", variant: "Mini", category: "mouse", specs: { weight_g: 52, wireless: true, shape: "symmetrical", max_dpi: 26000, polling_hz: 1000, battery_hours: 70, use: ["gaming"] }, msrp: 95, sale: OCCASIONAL, released_on: "2023-06-01" },
  { sku: "LMZ-ATLMINI", family: "lamzu-atlantis-mini", name: "Lamzu Atlantis Mini 4K", brand: "Lamzu", model: "Atlantis Mini 4K", category: "mouse", specs: { weight_g: 49, wireless: true, shape: "symmetrical", max_dpi: 26000, polling_hz: 4000, battery_hours: 70, use: ["gaming"] }, msrp: 99, sale: OCCASIONAL, released_on: "2023-11-15" },
  { sku: "ZWE-EC2CW", family: "zowie-ec2-cw", name: "Zowie EC2-CW", brand: "Zowie", model: "EC2-CW", category: "mouse", specs: { weight_g: 77, wireless: true, shape: "ergonomic", max_dpi: 3200, polling_hz: 1000, battery_hours: 70, use: ["gaming"] }, msrp: 149, sale: RARE, released_on: "2023-03-01" },
  { sku: "LGT-G305", family: "logitech-g305", name: "Logitech G305 Lightspeed", brand: "Logitech", model: "G305", category: "mouse", specs: { weight_g: 99, wireless: true, shape: "symmetrical", max_dpi: 12000, polling_hz: 1000, battery_hours: 250, use: ["gaming", "travel"] }, msrp: 49, sale: FREQUENT, released_on: "2018-05-01" },
  { sku: "GLR-MO2W", family: "glorious-model-o-2-wireless", name: "Glorious Model O 2 Wireless", brand: "Glorious", model: "Model O 2 Wireless", category: "mouse", specs: { weight_g: 68, wireless: true, shape: "symmetrical", max_dpi: 26000, polling_hz: 4000, battery_hours: 110, use: ["gaming"] }, msrp: 99, sale: FREQUENT, released_on: "2023-04-20" },
  { sku: "LGT-MXM3S", family: "logitech-mx-master-3s", name: "Logitech MX Master 3S", brand: "Logitech", model: "MX Master 3S", category: "mouse", specs: { weight_g: 141, wireless: true, shape: "ergonomic", max_dpi: 8000, polling_hz: 125, battery_hours: 1680, use: ["productivity"] }, msrp: 99, sale: FREQUENT, released_on: "2022-05-24" },
  { sku: "NWL-FEATHER2", family: "northwind-labs-featherlite-2", name: "Northwind Labs Featherlite 2 Wireless", brand: "Northwind Labs", model: "Featherlite 2", category: "mouse", specs: { weight_g: 46, wireless: true, shape: "symmetrical", max_dpi: 30000, polling_hz: 8000, battery_hours: 80, use: ["gaming"] }, msrp: 89, sale: OCCASIONAL, released_on: "2026-12-01", launchAfterHours: 6, historyDays: 0 },

  // Monitors
  { sku: "ASU-PG27AQDM", family: "asus-pg27aqdm", name: "ASUS ROG Swift OLED PG27AQDM", brand: "ASUS", model: "PG27AQDM", category: "monitor", specs: { size_in: 26.5, resolution: "1440p", refresh_hz: 240, panel: "OLED", response_ms: 0.03, hdr: "True Black 400" }, msrp: 899, sale: FREQUENT, released_on: "2023-06-15" },
  { sku: "LG-27GR95QE", family: "lg-27gr95qe", name: "LG UltraGear 27GR95QE OLED", brand: "LG", model: "27GR95QE-B", category: "monitor", specs: { size_in: 27, resolution: "1440p", refresh_hz: 240, panel: "OLED", response_ms: 0.03, hdr: "True Black 400" }, msrp: 999, sale: FREQUENT, released_on: "2023-01-10" },
  { sku: "MSI-271QPX", family: "msi-mag-271qpx", name: "MSI MAG 271QPX QD-OLED E2", brand: "MSI", model: "MAG 271QPX E2", category: "monitor", specs: { size_in: 26.5, resolution: "1440p", refresh_hz: 360, panel: "OLED", response_ms: 0.03, hdr: "True Black 400" }, msrp: 649, sale: FREQUENT, released_on: "2024-09-01" },
  { sku: "SAM-G60SD", family: "samsung-odyssey-oled-g6", name: "Samsung Odyssey OLED G6 (G60SD)", brand: "Samsung", model: "LS27DG602SNXZA", category: "monitor", specs: { size_in: 27, resolution: "1440p", refresh_hz: 360, panel: "OLED", response_ms: 0.03, hdr: "True Black 400" }, msrp: 799, sale: FREQUENT, released_on: "2024-07-01" },
  { sku: "DEL-AW2725DF", family: "alienware-aw2725df", name: "Alienware AW2725DF QD-OLED", brand: "Dell", model: "AW2725DF", category: "monitor", specs: { size_in: 26.7, resolution: "1440p", refresh_hz: 360, panel: "OLED", response_ms: 0.03, hdr: "True Black 400" }, msrp: 899, sale: OCCASIONAL, released_on: "2024-05-01" },
  { sku: "DEL-S2721DGF", family: "dell-s2721dgf", name: "Dell S2721DGF", brand: "Dell", model: "S2721DGF", category: "monitor", specs: { size_in: 27, resolution: "1440p", refresh_hz: 165, panel: "IPS", response_ms: 1, hdr: "HDR400" }, msrp: 379, sale: FREQUENT, released_on: "2020-09-01" },
  { sku: "ASU-PG32UCDM", family: "asus-pg32ucdm", name: "ASUS ROG Swift OLED PG32UCDM", brand: "ASUS", model: "PG32UCDM", category: "monitor", specs: { size_in: 31.5, resolution: "4k", refresh_hz: 240, panel: "OLED", response_ms: 0.03, hdr: "True Black 400" }, msrp: 1299, sale: OCCASIONAL, released_on: "2024-03-01" },

  // Laptops (variants are separate products)
  { sku: "LEN-LEG5-G9-32", family: "lenovo-legion-5-gen9", name: "Lenovo Legion 5 Gen 9", brand: "Lenovo", model: "Legion 5 16IRX9", variant: "i7-14650HX / RTX 4060 / 32 GB / 1 TB", category: "laptop", specs: { ram_gb: 32, storage_gb: 1000, cpu: "Intel Core i7-14650HX", gpu: "RTX 4060", dedicated_gpu: true, screen_in: 16, weight_kg: 2.4, os: "Windows", use: ["engineering", "gaming", "programming"] }, msrp: 1399, sale: FREQUENT, released_on: "2024-03-01" },
  { sku: "LEN-LEG5-G9-16", family: "lenovo-legion-5-gen9", name: "Lenovo Legion 5 Gen 9", brand: "Lenovo", model: "Legion 5 16IRX9", variant: "i7-14650HX / RTX 4060 / 16 GB / 512 GB", category: "laptop", specs: { ram_gb: 16, storage_gb: 512, cpu: "Intel Core i7-14650HX", gpu: "RTX 4060", dedicated_gpu: true, screen_in: 16, weight_kg: 2.4, os: "Windows", use: ["gaming", "programming"] }, msrp: 1199, sale: FREQUENT, released_on: "2024-03-01" },
  { sku: "ASU-G14-2024-32", family: "asus-zephyrus-g14-2024", name: "ASUS ROG Zephyrus G14 (2024)", brand: "ASUS", model: "GA403UV", variant: "Ryzen 9 8945HS / RTX 4060 / 32 GB / 1 TB", category: "laptop", specs: { ram_gb: 32, storage_gb: 1000, cpu: "AMD Ryzen 9 8945HS", gpu: "RTX 4060", dedicated_gpu: true, screen_in: 14, weight_kg: 1.5, os: "Windows", use: ["engineering", "gaming", "creative", "travel", "programming"] }, msrp: 1599, sale: OCCASIONAL, released_on: "2024-02-15" },
  { sku: "DEL-XPS14-32", family: "dell-xps-14-9440", name: "Dell XPS 14 (9440)", brand: "Dell", model: "XPS 14 9440", variant: "Core Ultra 7 155H / 32 GB / 1 TB", category: "laptop", specs: { ram_gb: 32, storage_gb: 1000, cpu: "Intel Core Ultra 7 155H", gpu: "Intel Arc", dedicated_gpu: false, screen_in: 14.5, weight_kg: 1.7, os: "Windows", use: ["office", "programming", "travel"] }, msrp: 1699, sale: OCCASIONAL, released_on: "2024-02-20" },
  { sku: "HP-OMEN16-32", family: "hp-omen-16-2024", name: "HP Omen 16 (2024)", brand: "HP", model: "Omen 16-xf0", variant: "Ryzen 7 8845HS / RTX 4070 / 32 GB / 1 TB", category: "laptop", specs: { ram_gb: 32, storage_gb: 1000, cpu: "AMD Ryzen 7 8845HS", gpu: "RTX 4070", dedicated_gpu: true, screen_in: 16.1, weight_kg: 2.4, os: "Windows", use: ["engineering", "gaming", "creative"] }, msrp: 1449, sale: FREQUENT, released_on: "2024-05-01" },
  { sku: "APL-MBA13-M3-16", family: "apple-macbook-air-13-m3", name: "Apple MacBook Air 13\" (M3)", brand: "Apple", model: "MacBook Air M3", variant: "16 GB / 512 GB", category: "laptop", specs: { ram_gb: 16, storage_gb: 512, cpu: "Apple M3", gpu: "Apple M3 10-core", dedicated_gpu: false, screen_in: 13.6, weight_kg: 1.24, os: "macOS", use: ["office", "travel", "programming"] }, msrp: 1299, sale: FREQUENT, released_on: "2024-03-08" },
  { sku: "FRM-L13-32", family: "framework-laptop-13", name: "Framework Laptop 13 (Ryzen AI 300)", brand: "Framework", model: "Laptop 13", variant: "Ryzen AI 7 350 / 32 GB / 1 TB", category: "laptop", specs: { ram_gb: 32, storage_gb: 1000, cpu: "AMD Ryzen AI 7 350", gpu: "Radeon 860M", dedicated_gpu: false, screen_in: 13.5, weight_kg: 1.3, os: "Linux", use: ["programming", "travel", "office"] }, msrp: 1399, sale: RARE, released_on: "2025-04-01" },

  // GPUs
  { sku: "NV-RTX5070-FE", family: "nvidia-rtx-5070", name: "NVIDIA GeForce RTX 5070 Founders Edition", brand: "NVIDIA", model: "RTX 5070", variant: "Founders Edition 12 GB", category: "gpu", specs: { chipset: "RTX 5070", vram_gb: 12, perf_index: 100, tdp_w: 250, vendor: "NVIDIA" }, msrp: 549, sale: GPU, released_on: "2025-03-05" },
  { sku: "NV-RTX5070TI-AS", family: "nvidia-rtx-5070-ti", name: "ASUS Prime GeForce RTX 5070 Ti", brand: "ASUS", model: "PRIME-RTX5070TI-O16G", variant: "16 GB", category: "gpu", specs: { chipset: "RTX 5070 Ti", vram_gb: 16, perf_index: 121, tdp_w: 300, vendor: "NVIDIA" }, msrp: 799, sale: GPU, released_on: "2025-02-20" },
  { sku: "NV-RTX5060TI16-MS", family: "nvidia-rtx-5060-ti", name: "MSI GeForce RTX 5060 Ti Ventus 2X 16G", brand: "MSI", model: "RTX 5060 Ti Ventus 2X", variant: "16 GB", category: "gpu", specs: { chipset: "RTX 5060 Ti", vram_gb: 16, perf_index: 76, tdp_w: 180, vendor: "NVIDIA" }, msrp: 449, sale: GPU, released_on: "2025-04-16" },
  { sku: "AMD-RX9070-SP", family: "amd-rx-9070", name: "Sapphire Pulse Radeon RX 9070", brand: "Sapphire", model: "Pulse RX 9070", variant: "16 GB", category: "gpu", specs: { chipset: "RX 9070", vram_gb: 16, perf_index: 106, tdp_w: 220, vendor: "AMD" }, msrp: 579, sale: GPU, released_on: "2025-03-06" },
  { sku: "AMD-RX9070XT-PC", family: "amd-rx-9070-xt", name: "PowerColor Reaper Radeon RX 9070 XT", brand: "PowerColor", model: "Reaper RX 9070 XT", variant: "16 GB", category: "gpu", specs: { chipset: "RX 9070 XT", vram_gb: 16, perf_index: 117, tdp_w: 304, vendor: "AMD" }, msrp: 649, sale: GPU, released_on: "2025-03-06" },
  { sku: "AMD-RX9060XT16-GB", family: "amd-rx-9060-xt", name: "Gigabyte Radeon RX 9060 XT Gaming OC 16G", brand: "Gigabyte", model: "RX 9060 XT Gaming OC", variant: "16 GB", category: "gpu", specs: { chipset: "RX 9060 XT", vram_gb: 16, perf_index: 72, tdp_w: 160, vendor: "AMD" }, msrp: 389, sale: GPU, released_on: "2025-06-05" },
  { sku: "INT-B580-LE", family: "intel-arc-b580", name: "Intel Arc B580 Limited Edition", brand: "Intel", model: "Arc B580", variant: "12 GB", category: "gpu", specs: { chipset: "Arc B580", vram_gb: 12, perf_index: 56, tdp_w: 190, vendor: "Intel" }, msrp: 249, sale: GPU, released_on: "2024-12-13" },

  // Keyboards
  { sku: "WTG-60HEP", family: "wooting-60he", name: "Wooting 60HE+", brand: "Wooting", model: "60HE+", category: "keyboard", specs: { switch_type: "hall-effect", layout: "60%", wireless: false, rapid_trigger: true, hot_swap: true }, msrp: 175, sale: RARE, released_on: "2023-01-15" },
  { sku: "WTG-80HE", family: "wooting-80he", name: "Wooting 80HE", brand: "Wooting", model: "80HE", category: "keyboard", specs: { switch_type: "hall-effect", layout: "75%", wireless: false, rapid_trigger: true, hot_swap: true }, msrp: 200, sale: RARE, released_on: "2024-09-01" },
  { sku: "KCH-K2HE", family: "keychron-k2-he", name: "Keychron K2 HE", brand: "Keychron", model: "K2 HE", category: "keyboard", specs: { switch_type: "hall-effect", layout: "75%", wireless: true, rapid_trigger: true, hot_swap: true }, msrp: 140, sale: OCCASIONAL, released_on: "2024-11-01" },
  { sku: "MGK-FUN60P", family: "monsgeek-fun60-pro", name: "MonsGeek FUN60 Pro SP", brand: "MonsGeek", model: "FUN60 Pro", category: "keyboard", specs: { switch_type: "hall-effect", layout: "60%", wireless: false, rapid_trigger: true, hot_swap: true }, msrp: 60, sale: OCCASIONAL, released_on: "2024-10-01" },
  { sku: "SS-APEXPROTKL", family: "steelseries-apex-pro-tkl-2023", name: "SteelSeries Apex Pro TKL (2023)", brand: "SteelSeries", model: "Apex Pro TKL", category: "keyboard", specs: { switch_type: "hall-effect", layout: "tkl", wireless: false, rapid_trigger: true, hot_swap: false }, msrp: 189, sale: FREQUENT, released_on: "2023-01-10" },
  { sku: "RZR-HV3PTKL", family: "razer-huntsman-v3-pro-tkl", name: "Razer Huntsman V3 Pro TKL", brand: "Razer", model: "Huntsman V3 Pro TKL", category: "keyboard", specs: { switch_type: "optical", layout: "tkl", wireless: false, rapid_trigger: true, hot_swap: false }, msrp: 219, sale: FREQUENT, released_on: "2023-10-01" },
  { sku: "KCH-Q1MAX", family: "keychron-q1-max", name: "Keychron Q1 Max", brand: "Keychron", model: "Q1 Max", category: "keyboard", specs: { switch_type: "mechanical", layout: "75%", wireless: true, rapid_trigger: false, hot_swap: true }, msrp: 219, sale: RARE, released_on: "2023-08-01" },

  // Headphones
  { sku: "SNY-WH1000XM5", family: "sony-wh-1000xm5", name: "Sony WH-1000XM5", brand: "Sony", model: "WH-1000XM5", variant: "Black", category: "headphones", specs: { form: "over-ear", wireless: true, anc: true, battery_hours: 30 }, msrp: 399, sale: FREQUENT, released_on: "2022-05-20", refurb: true },
  { sku: "BOS-QCU", family: "bose-qc-ultra-headphones", name: "Bose QuietComfort Ultra Headphones", brand: "Bose", model: "QuietComfort Ultra", variant: "Black", category: "headphones", specs: { form: "over-ear", wireless: true, anc: true, battery_hours: 24 }, msrp: 429, sale: FREQUENT, released_on: "2023-10-01" },
  { sku: "APL-APP2-USBC", family: "apple-airpods-pro-2", name: "Apple AirPods Pro 2 (USB-C)", brand: "Apple", model: "AirPods Pro 2", category: "headphones", specs: { form: "in-ear", wireless: true, anc: true, battery_hours: 6 }, msrp: 249, sale: FREQUENT, released_on: "2023-09-22" },

  // Video games
  { sku: "GM-ELDENNR-PS5", family: "elden-ring-nightreign", name: "Elden Ring Nightreign (PS5)", brand: "Bandai Namco", model: "Elden Ring Nightreign", variant: "PS5 Standard", category: "video-game", specs: { platform: "PS5", genre: ["action", "rpg", "co-op"], edition: "Standard" }, msrp: 40, sale: FREQUENT, released_on: "2025-05-30" },
  { sku: "GM-ELDENNR-XSX", family: "elden-ring-nightreign", name: "Elden Ring Nightreign (Xbox Series X|S)", brand: "Bandai Namco", model: "Elden Ring Nightreign", variant: "Xbox Standard", category: "video-game", specs: { platform: "Xbox Series", genre: ["action", "rpg", "co-op"], edition: "Standard" }, msrp: 40, sale: FREQUENT, released_on: "2025-05-30" },
  { sku: "GM-ASTROBOT-PS5", family: "astro-bot", name: "Astro Bot (PS5)", brand: "Sony Interactive", model: "Astro Bot", variant: "PS5 Standard", category: "video-game", specs: { platform: "PS5", genre: ["platformer"], edition: "Standard" }, msrp: 60, sale: OCCASIONAL, released_on: "2024-09-06" },
];

export function sandboxUrl(retailerDomain: string, sku: string): string {
  return `https://${retailerDomain}/p/${sku.toLowerCase()}`;
}
