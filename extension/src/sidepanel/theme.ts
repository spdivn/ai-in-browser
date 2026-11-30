export type Scheme = "system" | "light" | "dark";

export interface ThemeSettings {
  scheme: Scheme;
  /** A PRESETS key, or "custom". */
  preset: string;
  custom: { from: string; to: string };
  /** WCAG high contrast: pure black/white, thick borders, no gradients. */
  contrast?: boolean;
}

export const PRESETS: Record<string, { name: string; from: string; to: string }> = {
  viola: { name: "Viola", from: "#6e40c9", to: "#bf8bff" },
  oceano: { name: "Oceano", from: "#0b5cad", to: "#5cc8ff" },
  smeraldo: { name: "Smeraldo", from: "#0f7b4f", to: "#5fe0a5" },
  tramonto: { name: "Tramonto", from: "#d9480f", to: "#f06595" },
  rosa: { name: "Rosa", from: "#c2255c", to: "#ff8fc7" },
  grafite: { name: "Grafite", from: "#3b4252", to: "#8f9bb3" },
};

export const DEFAULT_THEME: ThemeSettings = { scheme: "system", preset: "viola", custom: { from: "#6e40c9", to: "#bf8bff" } };

const HEX = /^#[0-9a-f]{6}$/i;

/** Relative luminance of a hex color, as WCAG defines it. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio between two #rrggbb colors. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** Blends two hex colors. */
const mix = (a: string, b: string, amount: number) =>
  `#${[1, 3, 5]
    .map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - amount) + parseInt(b.slice(i, i + 2), 16) * amount))
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;

/** `color`, moved towards black or white only as far as needed to read at 4.5:1 against `on`. */
export function readable(color: string, on: string): string {
  const target = luminance(on) > 0.18 ? "#000000" : "#ffffff";
  let out = color;
  for (let step = 1; step <= 20 && contrast(out, on) < 4.5; step++) out = mix(color, target, step / 20);
  return out;
}

/** The six-digit form of white's short notation. */
const hex6 = (c: string) => (c === "#fff" ? "#ffffff" : c);
/** The least favorable surfaces text and focus rings sit on, light and dark. */
const LIGHT_SURFACE = "#eeecf4";
const DARK_SURFACE = "#2a2830";

/** Theme colors adjusted until they can be read: text on the gradient, and links and focus on the surfaces. */
export function readableColors(t: ThemeSettings): { userFrom: string; userTo: string; inkLight: string; inkDark: string; fg: string } {
  const { from, to, fg } = themeColors(t);
  const on = hex6(fg);
  return {
    userFrom: readable(from, on),
    userTo: readable(mix(from, to, 0.45), on),
    inkLight: readable(from, LIGHT_SURFACE),
    inkDark: readable(to, DARK_SURFACE),
    fg,
  };
}

const VARS = ["--brand-1", "--brand-3", "--user-fg", "--user-from", "--user-to", "--ink-light", "--ink-dark"];

/** Gradient colors for the theme, and a readable text color on top of them. */
export function themeColors(t: ThemeSettings): { from: string; to: string; fg: string } {
  const preset = PRESETS[t.preset] ?? PRESETS.viola!;
  const useCustom = t.preset === "custom" && HEX.test(t.custom?.from ?? "") && HEX.test(t.custom?.to ?? "");
  const { from, to } = useCustom ? t.custom : preset;
  // White text needs a dark enough gradient (the brighter end matters less: it is the smaller part).
  const fg = (2 * luminance(from) + luminance(to)) / 3 > 0.45 ? "#1f2328" : "#fff";
  return { from, to, fg };
}

/** Applies scheme, colors and contrast to the document. */
export function applyTheme(root: HTMLElement, t: ThemeSettings): void {
  root.dataset.scheme = t.scheme;
  if (t.contrast) {
    root.dataset.contrast = "high";
    for (const v of VARS) root.style.removeProperty(v);
    return;
  }
  delete root.dataset.contrast;
  const { from, to, fg } = themeColors(t);
  root.style.setProperty("--brand-1", from);
  root.style.setProperty("--brand-3", to);
  root.style.setProperty("--user-fg", fg);
  const safe = readableColors(t);
  root.style.setProperty("--user-from", safe.userFrom);
  root.style.setProperty("--user-to", safe.userTo);
  root.style.setProperty("--ink-light", safe.inkLight);
  root.style.setProperty("--ink-dark", safe.inkDark);
}

/** Colors of the toolbar icon: the theme gradient, or black and yellow in high contrast. */
export function iconColors(t: ThemeSettings): { from: string; to: string; fg: string } {
  return t.contrast ? { from: "#000", to: "#000", fg: "#ffe600" } : themeColors(t);
}
