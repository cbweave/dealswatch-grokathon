// Synthesizes the demo's soundtrack (original, so there are no licensing questions):
// an upbeat 120 BPM electronic track whose sections and hits follow the video's cue times.
//
//   node music.mjs <cues.json> <out.wav>
//
// cues.json: { "duration": seconds, "cues": [{ "t": seconds, "kind": "drop" | "break" | "hit" | "outro" }] }

import { readFileSync, writeFileSync } from "node:fs";

const [cuesPath, outPath] = process.argv.slice(2);
const { duration, cues } = JSON.parse(readFileSync(cuesPath, "utf8"));
const SR = 44100;
const BPM = 120;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const N = Math.ceil((duration + 1.5) * SR);
const L = new Float32Array(N);
const R = new Float32Array(N);
const side = new Float32Array(N).fill(1); // sidechain gain driven by the kick

// ------------------------------------------------------------------ arrangement
// Each bar gets a section: intro (pads only), build (adds hats + riser), full, break (no kick), outro.
const bars = Math.ceil(duration / BAR);
const section = new Array(bars).fill("full");
const barOf = (t) => Math.round(t / BAR);
const sorted = [...cues].sort((a, b) => a.t - b.t);
const firstDrop = sorted.find((c) => c.kind === "drop");
for (let b = 0; b < bars; b++) {
  const t = b * BAR;
  let kind = "intro";
  for (const c of sorted) if (barOf(c.t) <= b && c.kind !== "hit") kind = c.kind;
  if (kind === "intro" && firstDrop && b >= barOf(firstDrop.t) - 2) kind = "build";
  if (kind === "drop") kind = "full";
  section[b] = kind;
}
// The bar before each drop builds (riser, snare roll, no kick on the last beat).
const dropBars = new Set(sorted.filter((c) => c.kind === "drop").map((c) => barOf(c.t)));

// Am - F - C - G
const CHORDS = [
  [57, 60, 64],
  [53, 57, 60],
  [48, 52, 55],
  [55, 59, 62],
];
const ROOTS = [45, 41, 36, 43];
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ------------------------------------------------------------------ helpers
let seed = 1234567;
const noise = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return (seed / 0x7fffffff) * 2 - 1;
};
function add(i, l, r = l) {
  if (i >= 0 && i < N) {
    L[i] += l;
    R[i] += r;
  }
}
function svf() {
  // Chamberlin state-variable filter
  let low = 0, band = 0;
  return (x, cutoff, q = 0.7) => {
    const f = 2 * Math.sin((Math.PI * Math.min(cutoff, SR / 6)) / SR);
    low += f * band;
    const high = x - low - q * band;
    band += f * high;
    return { low, band, high };
  };
}
const saw = (ph) => 2 * (ph - Math.floor(ph + 0.5));

// ------------------------------------------------------------------ instruments
function kick(t, gain = 1) {
  const s = Math.floor(t * SR);
  let ph = 0;
  for (let i = 0; i < 0.45 * SR; i++) {
    const tt = i / SR;
    const f = 48 + 110 * Math.exp(-tt * 28);
    ph += f / SR;
    const env = Math.exp(-tt * 7.5);
    const click = i < 200 ? noise() * 0.25 * (1 - i / 200) : 0;
    const v = (Math.sin(2 * Math.PI * ph) * env + click) * 0.9 * gain;
    add(s + i, v);
  }
  // sidechain: duck pads/bass for ~200 ms
  for (let i = 0; i < 0.3 * SR && s + i < N; i++) side[s + i] = Math.min(side[s + i], 0.25 + 0.75 * Math.min(1, i / (0.22 * SR)));
}
function clap(t, gain = 1) {
  const s = Math.floor(t * SR);
  const f = svf();
  for (let i = 0; i < 0.25 * SR; i++) {
    const tt = i / SR;
    const bursts = tt < 0.03 ? Math.exp(-((tt * 1000) % 10) * 0.35) : 1;
    const env = Math.exp(-tt * 18) * bursts;
    const v = f(noise(), 1500, 1.2).band * env * 0.9 * gain;
    add(s + i, v * 0.9, v);
  }
}
function hat(t, open = false, gain = 1) {
  const s = Math.floor(t * SR);
  const f = svf();
  const len = open ? 0.22 : 0.05;
  const pan = open ? 0.75 : 0.55;
  for (let i = 0; i < len * SR; i++) {
    const tt = i / SR;
    const v = f(noise(), 9000, 0.6).high * Math.exp(-tt * (open ? 14 : 70)) * 0.22 * gain;
    add(s + i, v * pan, v * (1.4 - pan));
  }
}
function bass(t, midi, len, gain = 1) {
  const s = Math.floor(t * SR);
  const f = svf();
  let ph = 0, ph2 = 0;
  for (let i = 0; i < len * SR; i++) {
    const tt = i / SR;
    ph += hz(midi) / SR;
    ph2 += (hz(midi) * 1.004) / SR;
    const env = Math.min(1, tt / 0.005) * Math.exp(-tt * 3) * (tt > len - 0.02 ? (len - tt) / 0.02 : 1);
    const cut = 220 + 1400 * Math.exp(-tt * 14);
    const v = f((saw(ph) + saw(ph2)) * 0.5, cut, 0.5).low * env * 0.55 * gain;
    add(s + i, v * side[s + i] ** 0.5 || 0);
  }
}
function pluck(t, midi, gain = 1, pan = 0.5) {
  const s = Math.floor(t * SR);
  const f = svf();
  let ph = 0, ph2 = 0;
  const len = 0.35;
  for (let i = 0; i < len * SR; i++) {
    const tt = i / SR;
    ph += hz(midi) / SR;
    ph2 += (hz(midi) * 1.007) / SR;
    const env = Math.min(1, tt / 0.003) * Math.exp(-tt * 9);
    const v = f(saw(ph) * 0.6 + saw(ph2) * 0.4, 600 + 4500 * Math.exp(-tt * 18), 0.4).low * env * 0.16 * gain;
    add(s + i, v * (1 - pan) * 2, v * pan * 2);
  }
}
function pad(t, chord, len, gain = 1, cutoff = 1800) {
  const s = Math.floor(t * SR);
  const fl = svf(), fr = svf();
  const voices = chord.flatMap((m) => [hz(m) * 0.997, hz(m) * 1.003, hz(m + 12) * 1.001]);
  const ph = voices.map(() => Math.random());
  for (let i = 0; i < len * SR; i++) {
    const tt = i / SR;
    let a = 0, b = 0;
    for (let v = 0; v < voices.length; v++) {
      ph[v] += voices[v] / SR;
      const x = saw(ph[v]);
      if (v % 2) a += x; else b += x;
    }
    const env = Math.min(1, tt / 0.25) * Math.min(1, (len - tt) / 0.3);
    const sc = side[s + i] ?? 1;
    const g = (0.16 * gain * env * sc) / voices.length * 2;
    add(s + i, fl(a, cutoff, 0.6).low * g, fr(b, cutoff, 0.6).low * g);
  }
}
function riser(t0, t1, gain = 1) {
  const s = Math.floor(t0 * SR);
  const f = svf();
  const len = (t1 - t0) * SR;
  for (let i = 0; i < len; i++) {
    const k = i / len;
    const v = f(noise(), 400 + 9000 * k * k, 0.5).band * k * k * 0.5 * gain;
    add(s + i, v * (0.6 + 0.4 * Math.sin(k * 40)), v * (0.6 - 0.4 * Math.sin(k * 40)));
  }
}
function impact(t, gain = 1) {
  const s = Math.floor(t * SR);
  const f = svf();
  let ph = 0;
  for (let i = 0; i < 1.6 * SR; i++) {
    const tt = i / SR;
    ph += (38 + 70 * Math.exp(-tt * 9)) / SR;
    const boom = Math.sin(2 * Math.PI * ph) * Math.exp(-tt * 2.6) * 0.8;
    const crash = f(noise(), 7000, 0.7).high * Math.exp(-tt * 2.2) * 0.25;
    add(s + i, (boom + crash * 0.9) * gain, (boom + crash * 1.1) * gain);
  }
}
function whoosh(t, gain = 1) {
  const s = Math.floor((t - 0.45) * SR);
  const f = svf();
  const len = 0.7 * SR;
  for (let i = 0; i < len; i++) {
    const k = i / len;
    const env = Math.sin(Math.PI * k) ** 2;
    const v = f(noise(), 300 + 6000 * Math.sin(Math.PI * k), 1.4).band * env * 0.35 * gain;
    add(s + i, v * (1 - k) * 1.6, v * k * 1.6);
  }
}
function bell(t, midi, gain = 1) {
  const s = Math.floor(t * SR);
  for (let i = 0; i < 2.5 * SR; i++) {
    const tt = i / SR;
    const v = (Math.sin(2 * Math.PI * hz(midi) * tt) + 0.5 * Math.sin(2 * Math.PI * hz(midi) * 2.76 * tt) * Math.exp(-tt * 3)) * Math.exp(-tt * 2.2) * 0.12 * gain;
    add(s + i, v, v);
  }
}

// ------------------------------------------------------------------ render
// Kicks first so the sidechain envelope exists before pads and bass are rendered.
for (let b = 0; b < bars; b++) {
  const sec = section[b];
  const t0 = b * BAR;
  if (sec === "full") for (let q = 0; q < 4; q++) kick(t0 + q * BEAT);
  if (sec === "build") for (let q = 0; q < 4; q++) kick(t0 + q * BEAT, 0.55);
  if (sec === "break") kick(t0, 0.6);
}
for (let b = 0; b < bars; b++) {
  const sec = section[b];
  const t0 = b * BAR;
  const ci = b % 4;
  const chord = CHORDS[ci];
  const nextIsDrop = dropBars.has(b + 1);
  const padCut = sec === "intro" ? 700 + 250 * b : sec === "break" ? 1100 : sec === "outro" ? 1300 : 2200;
  pad(t0, chord, BAR + 0.05, sec === "full" ? 1 : 1.3, padCut);
  if (sec === "full" || sec === "break") {
    for (let e = 0; e < 8; e++) if (e % 2 === 1 || sec === "full") bass(t0 + e * (BEAT / 2), ROOTS[ci] + (e === 7 ? 12 : 0), BEAT / 2 - 0.02, sec === "break" ? 0.6 : 1);
  }
  {
    const arpGain = sec === "intro" ? 0.35 : sec === "outro" ? 0.3 : 1;
    const arp = [chord[0] + 12, chord[1] + 12, chord[2] + 12, chord[1] + 24, chord[2] + 12, chord[0] + 24, chord[1] + 12, chord[2] + 12];
    for (let x = 0; x < 16; x++) {
      const t = t0 + x * (BEAT / 4);
      const g = (sec === "build" ? 0.5 + 0.5 * (x / 16) : 1) * arpGain;
      pluck(t, arp[x % 8], g, x % 2 ? 0.3 : 0.7);
      pluck(t + BEAT * 0.75, arp[x % 8], g * 0.3, x % 2 ? 0.75 : 0.25); // dotted-eighth echo
    }
  }
  if (sec === "full") {
    clap(t0 + BEAT);
    clap(t0 + 3 * BEAT);
    for (let e = 0; e < 8; e++) hat(t0 + e * (BEAT / 2) + BEAT / 2 * 0, e % 2 === 1, e % 2 ? 1 : 0.7);
    for (let x = 0; x < 16; x++) if (x % 4 === 3) hat(t0 + x * (BEAT / 4), false, 0.5);
  }
  if (sec === "build") for (let e = 0; e < 8; e++) hat(t0 + e * (BEAT / 2), false, 0.6);
  if (sec === "break") for (let e = 0; e < 4; e++) hat(t0 + e * BEAT + BEAT / 2, true, 0.6);
  if (nextIsDrop) {
    riser(t0, t0 + BAR, 1);
    for (let x = 8; x < 16; x++) clap(t0 + x * (BEAT / 4), 0.25 + (x - 8) * 0.07);
  }
  if (sec === "outro" && b === barOf(sorted.find((c) => c.kind === "outro")?.t ?? -99)) bell(t0, 81, 1);
}
for (const c of sorted) {
  if (c.kind === "drop" || c.kind === "outro") impact(c.t, c.kind === "outro" ? 0.8 : 1);
  if (c.kind === "hit") whoosh(c.t, 0.8);
}
impact(0.02, 0.7);

// ------------------------------------------------------------------ master
const fadeStart = duration - 2.5;
let peak = 0;
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const fade = t > fadeStart ? Math.max(0, 1 - (t - fadeStart) / 2.5) : 1;
  const fadeIn = Math.min(1, t / 0.05);
  L[i] = Math.tanh(L[i] * 1.4) * fade * fadeIn;
  R[i] = Math.tanh(R[i] * 1.4) * fade * fadeIn;
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const gain = 0.89 / (peak || 1);
const samples = Math.ceil(duration * SR);
const buf = Buffer.alloc(44 + samples * 4);
buf.write("RIFF", 0);
buf.writeUInt32LE(36 + samples * 4, 4);
buf.write("WAVEfmt ", 8);
buf.writeUInt32LE(16, 16);
buf.writeUInt16LE(1, 20);
buf.writeUInt16LE(2, 22);
buf.writeUInt32LE(SR, 24);
buf.writeUInt32LE(SR * 4, 28);
buf.writeUInt16LE(4, 32);
buf.writeUInt16LE(16, 34);
buf.write("data", 36);
buf.writeUInt32LE(samples * 4, 40);
for (let i = 0; i < samples; i++) {
  buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * gain)) * 32767), 44 + i * 4);
  buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * gain)) * 32767), 46 + i * 4);
}
writeFileSync(outPath, buf);
console.log(`music: ${duration.toFixed(1)} s, ${bars} bars at ${BPM} BPM -> ${outPath}`);
