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

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Gradient colors for the theme, and a readable text color on top of them. */
export function themeColors(t: ThemeSettings): { from: string; to: string; fg: string } {
  const preset = PRESETS[t.preset] ?? PRESETS.viola!;
  const useCustom = t.preset === "custom" && HEX.test(t.custom?.from ?? "") && HEX.test(t.custom?.to ?? "");
  const { from, to } = useCustom ? t.custom : preset;
  // White text needs a dark enough gradient (the brighter end matters less: it is the smaller part).
  const fg = (2 * luminance(from) + luminance(to)) / 3 > 0.45 ? "#1f2328" : "#fff";
  return { from, to, fg };
}

export function applyTheme(root: HTMLElement, t: ThemeSettings): void {
  root.dataset.scheme = t.scheme;
  if (t.contrast) {
    root.dataset.contrast = "high";
    for (const v of ["--brand-1", "--brand-3", "--user-fg"]) root.style.removeProperty(v);
    return;
  }
  delete root.dataset.contrast;
  const { from, to, fg } = themeColors(t);
  root.style.setProperty("--brand-1", from);
  root.style.setProperty("--brand-3", to);
  root.style.setProperty("--user-fg", fg);
}

/** Colors of the toolbar icon: the theme gradient, or black and yellow in high contrast. */
export function iconColors(t: ThemeSettings): { from: string; to: string; fg: string } {
  return t.contrast ? { from: "#000", to: "#000", fg: "#ffe600" } : themeColors(t);
}
