// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, PRESETS, applyTheme, contrast, iconColors, readableColors, themeColors } from "../extension/src/sidepanel/theme";

describe("theme", () => {
  it("applies a preset palette and the color scheme", () => {
    const root = document.createElement("div");
    applyTheme(root, { ...DEFAULT_THEME, preset: "oceano", scheme: "dark" });
    expect(root.dataset.scheme).toBe("dark");
    expect(root.style.getPropertyValue("--brand-1")).toBe(PRESETS.oceano!.from);
    expect(root.style.getPropertyValue("--brand-3")).toBe(PRESETS.oceano!.to);
    expect(root.style.getPropertyValue("--user-fg")).toBe("#fff");
  });

  it("uses custom colors, dark text on light ones, and falls back on unknown presets", () => {
    expect(themeColors({ ...DEFAULT_THEME, preset: "custom", custom: { from: "#ffee99", to: "#ffffff" } })).toEqual({
      from: "#ffee99",
      to: "#ffffff",
      fg: "#1f2328",
    });
    expect(themeColors({ ...DEFAULT_THEME, preset: "nope" })).toEqual({ from: PRESETS.viola!.from, to: PRESETS.viola!.to, fg: "#fff" });
    expect(themeColors({ ...DEFAULT_THEME, preset: "custom", custom: { from: "red", to: "x" } }).from).toBe(PRESETS.viola!.from);
  });

  it("high contrast mode drops the theme colors so the CSS can use pure black/white", () => {
    const root = document.createElement("div");
    applyTheme(root, { ...DEFAULT_THEME, preset: "oceano" });
    applyTheme(root, { ...DEFAULT_THEME, preset: "oceano", contrast: true });
    expect(root.dataset.contrast).toBe("high");
    expect(root.style.getPropertyValue("--brand-1")).toBe("");
    expect(root.style.getPropertyValue("--user-fg")).toBe("");
    applyTheme(root, { ...DEFAULT_THEME, preset: "oceano" });
    expect(root.dataset.contrast).toBeUndefined();
    expect(root.style.getPropertyValue("--brand-1")).toBe(PRESETS.oceano!.from);
  });

  it("gives the toolbar icon the theme gradient, or black and yellow in high contrast", () => {
    expect(iconColors({ ...DEFAULT_THEME, preset: "oceano" })).toEqual({ from: PRESETS.oceano!.from, to: PRESETS.oceano!.to, fg: "#fff" });
    expect(iconColors({ ...DEFAULT_THEME, contrast: true })).toEqual({ from: "#000", to: "#000", fg: "#ffe600" });
  });

  it("keeps text, links and focus readable with every preset and with hard custom colors", () => {
    const themes = [
      ...Object.keys(PRESETS).map((preset) => ({ ...DEFAULT_THEME, preset })),
      { ...DEFAULT_THEME, preset: "custom", custom: { from: "#ffee99", to: "#ffffff" } },
      { ...DEFAULT_THEME, preset: "custom", custom: { from: "#777777", to: "#888888" } },
    ];
    for (const theme of themes) {
      const c = readableColors(theme);
      const fg = c.fg === "#fff" ? "#ffffff" : c.fg;
      for (const [color, on] of [
        [c.userFrom, fg],
        [c.userTo, fg],
        [c.inkLight, "#eeecf4"],
        [c.inkDark, "#2a2830"],
      ] as const)
        expect(contrast(color, on), `${theme.preset} ${color} on ${on}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
