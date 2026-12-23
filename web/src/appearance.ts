// How the whole app looks (PC and phone): the user's own colours, cards, corners, text size, spacing and motion, on
// top of the app's CSS variables. "Default" sets nothing, so the app looks exactly as designed. Saved on this device.
import { store } from "./local/storage";

export type Cards = "glass" | "solid" | "outline";
export type Look = {
  preset: string;
  accent: string | null;          // any colour; null: the preset's, or blue
  page: string | null;            // the background colour; null: the preset's
  glow: number;                   // the soft accent glow behind the page, 0..1 (1 = as designed)
  cards: Cards;
  radius: number;                 // card corners (px); 18 = as designed
  text: number;                   // base text size (px); 14 = as designed
  compact: boolean;               // tighter spacing
  safeColors: boolean;            // blue / orange for up / down (colour-blind safe) instead of green / red
  motion: boolean;
};
export const DEFAULT_LOOK: Look = { preset: "default", accent: null, page: null, glow: 1, cards: "glass", radius: 18, text: 14,
  compact: false, safeColors: false, motion: true };

type Palette = { page: string; surface: string; surface2: string; surface3: string; text?: string; text2?: string; muted?: string;
  border?: string; light?: boolean };
export const PRESETS: { id: string; name: string; accent: string | null; pal: Palette | null }[] = [
  { id: "default", name: "Default", accent: null, pal: null },
  { id: "midnight", name: "Midnight", accent: "#6c8cff", pal: { page: "#070b16", surface: "#0f1526", surface2: "#151d33", surface3: "#1d2741" } },
  { id: "oled", name: "Black", accent: "#3987e5", pal: { page: "#000000", surface: "#0b0b0b", surface2: "#141414", surface3: "#1d1d1d" } },
  { id: "forest", name: "Forest", accent: "#1fae7a", pal: { page: "#08110d", surface: "#0f1a15", surface2: "#15231c", surface3: "#1c2d25" } },
  { id: "sunset", name: "Sunset", accent: "#ff7a59", pal: { page: "#140b10", surface: "#1e1218", surface2: "#281820", surface3: "#33202a" } },
  { id: "ocean", name: "Ocean", accent: "#13b5c9", pal: { page: "#06121a", surface: "#0c1b25", surface2: "#112431", surface3: "#172e3d" } },
  { id: "paper", name: "Paper", accent: "#2f6fd0", pal: { page: "#f3f1ec", surface: "#ffffff", surface2: "#f1efe9", surface3: "#e7e4dd",
    text: "#1c1c1a", text2: "#3e3d39", muted: "#6d6b64", border: "rgba(0, 0, 0, 0.11)", light: true } },
];
export const ACCENTS = ["#3987e5", "#1fae7a", "#8f7cf0", "#6c8cff", "#13b5c9", "#ff7a59", "#d55181", "#c98500", "#e5484d"];

const KEY = "appearance";
const rgb = (hex: string) => { const n = parseInt(hex.slice(1), 16); return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`; };
const hex = (v: unknown): string | null => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
const num = (v: unknown, lo: number, hi: number, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/** Contrast (WCAG) of white text on a colour. */
export function whiteOn(c: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}
/** The accent for a button with white text: darkened only as far as the text needs (with room for the button's light edge). */
export function buttonColor(accent: string): string {
  let c = accent;
  for (let k = 0.98; whiteOn(c) < 4.8 && k > 0; k -= 0.02)
    c = "#" + [1, 3, 5].map((i) => Math.round(parseInt(accent.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("");
  return c;
}

export function cleanLook(x: unknown): Look {
  if (!x || typeof x !== "object") return { ...DEFAULT_LOOK };
  const o = x as Partial<Look>;
  return {
    preset: PRESETS.some((p) => p.id === o.preset) ? o.preset! : "default",
    accent: hex(o.accent), page: hex(o.page), glow: num(o.glow, 0, 1.5, 1),
    cards: o.cards === "solid" || o.cards === "outline" ? o.cards : "glass",
    radius: Math.round(num(o.radius, 2, 28, 18)), text: Math.round(num(o.text, 12, 18, 14)),
    compact: !!o.compact, safeColors: !!o.safeColors, motion: o.motion !== false,
  };
}
export const isDefault = (l: Look) => JSON.stringify(cleanLook(l)) === JSON.stringify(DEFAULT_LOOK);

/** The CSS variables a look sets (empty for the default look: the stylesheet's own values stay). */
export function varsOf(l: Look): Record<string, string> {
  const v: Record<string, string> = {};
  const pal = PRESETS.find((p) => p.id === l.preset)?.pal ?? null;
  const accent = l.accent ?? PRESETS.find((p) => p.id === l.preset)?.accent ?? null;
  if (accent) { v["--accent"] = accent; v["--accent-rgb"] = rgb(accent); v["--accent-btn"] = buttonColor(accent); }
  if (pal) {
    v["--page"] = pal.page; v["--surface"] = pal.surface; v["--surface-2"] = pal.surface2; v["--surface-3"] = pal.surface3;
    v["--grid"] = pal.surface3; v["--axis"] = pal.surface3;
    if (pal.text) v["--text"] = pal.text;
    if (pal.text2) v["--text-2"] = pal.text2;
    if (pal.muted) v["--muted"] = pal.muted;
    if (pal.border) { v["--border"] = pal.border; v["--glass-border"] = pal.border; v["--glass"] = "rgba(0, 0, 0, 0.025)"; v["--glass-2"] = "rgba(0, 0, 0, 0.045)"; }
  }
  if (l.page) v["--page"] = l.page;
  if (l.glow !== 1) v["--glow"] = String(l.glow);
  if (l.radius !== 18) { v["--card-radius"] = `${l.radius}px`; v["--radius"] = `${Math.round(l.radius * 2 / 3)}px`; }
  if (l.safeColors) {   // colour-blind safe blue/orange; darker on the light look so text keeps 4.5:1
    const light = pal?.light ?? false;
    v["--up"] = light ? "#1f6fc9" : "#3b8fe8"; v["--down"] = light ? "#a35300" : "#f08a24";
  }
  return v;
}

let applied: string[] = [];
/** Puts a look on the page at once (the whole app changes while the studio is open). */
export function applyLook(l: Look, root: HTMLElement = document.documentElement): void {
  for (const k of applied) root.style.removeProperty(k);
  const v = varsOf(l);
  for (const [k, val] of Object.entries(v)) root.style.setProperty(k, val);
  applied = Object.keys(v);
  root.style.fontSize = l.text !== 14 ? `${l.text}px` : "";
  const d = root.dataset;
  const light = PRESETS.find((p) => p.id === l.preset)?.pal?.light ?? false;
  if (light) d.scheme = "light"; else delete d.scheme;
  if (l.cards !== "glass") d.cards = l.cards; else delete d.cards;
  if (l.compact) d.density = "compact"; else delete d.density;
  if (!l.motion) d.motion = "off"; else delete d.motion;
  if (l.glow !== 1) d.glow = "custom"; else delete d.glow;
}
export async function loadLook(): Promise<Look> { return cleanLook(await store.getJson<unknown>(KEY, null)); }
export async function saveLook(l: Look): Promise<void> {
  if (isDefault(l)) await store.remove(KEY); else await store.setJson(KEY, cleanLook(l));
}
/** At start: the saved look, before the first screen if it is there in time. */
export function bootLook(): void { loadLook().then(applyLook).catch(() => undefined); }
