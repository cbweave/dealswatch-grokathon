import { test } from "node:test";
import assert from "node:assert/strict";
import { categorize, extractSpecs } from "../src/providers/specs.ts";
import { cleanTitle, conditionOf } from "../src/providers/shopify.ts";

test("categorize real store titles and skips accessories", () => {
  assert.equal(categorize("LAMZU MAYA X V2", "Gaming Mouse"), "mouse");
  assert.equal(categorize("Keychron K2 HE Wireless Magnetic Switch Custom Keyboard", "Custom Keyboards"), "keyboard");
  assert.equal(categorize("Keychron Premium Coiled Aviator Cable 8K", "Z-Others"), "other");
  assert.equal(categorize("LAMZU Mouse Skates for Atlantis", "Skates"), "other");
  assert.equal(categorize("GMMK 3 Keycaps", "Keycaps"), "other");
  assert.equal(categorize("Glorious PC Gaming Race Mouse Pad", "Mousepad"), "other");
  assert.equal(categorize("Keychron Keyboard Wood Siding", "Z-Others"), "other");
  assert.equal(categorize("Keychron Keyboard Dust Cover", "Z-Others"), "other");
  assert.equal(categorize("Keychron Custom Keyboard Industry Design Open Source Project - P HE Series", "Custom Keyboards"), "other");
  assert.equal(categorize("Keychron F4 HE 8K Vibe Coding Keypad", "Custom Keyboards"), "other");
  assert.equal(categorize("Keychron C3 HE Wired Magnetic Switch Keyboard", "Wired Keyboards"), "keyboard");
});

test("extract only stated specs from retailer text", () => {
  const mouse = extractSpecs("mouse", "Keychron G3 Ultra Light Wireless Mouse", "Weighs just 44 g with a PixArt 3950 sensor and 8K polling.");
  assert.deepEqual(mouse, { weight_g: 44, wireless: true, polling_hz: 8000 });
  const kb = extractSpecs("keyboard", "Keychron V15 HE 8K Wired Hot-swappable 75% Magnetic Switch Keyboard");
  assert.equal(kb.switch_type, "hall-effect");
  assert.equal(kb.layout, "75%");
  assert.equal(kb.wireless, false);
  assert.equal(kb.rapid_trigger, true);
  assert.deepEqual(extractSpecs("mouse", "Some Mouse", "no numbers here"), {});
});

test("monitor and laptop specs from HP/HyperX-style titles", () => {
  const t = "HyperX OMEN 27 inch QHD 240Hz Gaming Monitor - OMEN 27q G3";
  assert.equal(categorize(t, "HP Home Monitors"), "monitor");
  assert.deepEqual(extractSpecs("monitor", t), { size_in: 27, resolution: "1440p", refresh_hz: 240 });
  assert.equal(extractSpecs("monitor", "OMEN 27 inch UHD/FHD 160Hz/320Hz Dual Mode Gaming Monitor").refresh_hz, 320);
  const l = "HyperX OMEN 16 inch Gaming Laptop PC 16, Windows 11 Home, 16\", AMD Ryzen™ 9 8945HX, 32GB RAM, 2TB SSD, NVIDIA® GeForce RTX™ 5070";
  assert.equal(categorize(l, "HP Home Laptop PCs"), "laptop");
  const s = extractSpecs("laptop", l);
  assert.equal(s.ram_gb, 32);
  assert.equal(s.storage_gb, 2000);
  assert.equal(s.screen_in, 16);
  assert.equal(s.dedicated_gpu, true);
  assert.equal(s.os, "Windows");
  assert.match(String(s.cpu), /Ryzen 9/);
});

test("store junk is not a product", () => {
  for (const t of ["Black Friday Sale 2026", "Shogun test product", "$1 Reservation Card for EPOMAKER HIT", "Black Twill Nylon Backpack", "XSTRM USB Microphone", "Vanta Glass Feet", "EPOMAKER HE68 Lite X Click Lite Combo"])
    assert.equal(categorize(t, ""), "other", t);
  assert.equal(categorize("ATK × QK Hex80 V2 TKL Hall Effect Gaming Keyboard", ""), "keyboard");
  assert.equal(categorize("Maxwell 2 ANC Wireless Gaming Headset", "Gaming Headphone"), "headphones");
});

test("merchandise and spare parts stay out of the comparable categories", () => {
  assert.equal(categorize("ATK RS6 Collectible Mini Metal Keyboard Keychain"), "other");
  assert.equal(categorize("ATK Mouse-Shaped Bottle Opener Magnet"), "other");
  assert.equal(categorize("HyperX 3D x Warframe Headset Plates"), "other");
  assert.equal(categorize("EPOMAKER Winter Mystery Box 2026"), "other");
  assert.equal(categorize("soundcore AeroFit Left and Right Earbuds - Cozy Blue"), "other");
  assert.equal(categorize("ATK Hard Shell Keyboard Cases"), "other");
  assert.equal(categorize("soundcore Space One Active Noise Cancelling Headphones"), "headphones");
  assert.equal(categorize("ATK Blazing Sky Z1 Series Wireless Mouse"), "mouse");
});

test("store taglines are dropped and refurbished items are their own condition", () => {
  assert.equal(cleanTitle("Liberty 4 | High-Quality Sound True Wireless Earbuds"), "Liberty 4");
  assert.equal(cleanTitle("Keychron Q1 HE"), "Keychron Q1 HE");
  assert.equal(conditionOf("Sport X10 (Refurbished)"), "refurbished");
  assert.equal(conditionOf("Life A2 NC (Renewed)"), "refurbished");
  assert.equal(conditionOf("Life A2 NC"), "new");
});
