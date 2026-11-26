// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, PRESETS, applyTheme, themeColors } from "../extension/src/sidepanel/theme";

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
    expect(themeColors({ ...DEFAULT_THEME, preset: "custom", custom: { from: "#ffee99", to: "#ffffff" } })).toEqual({ from: "#ffee99", to: "#ffffff", fg: "#1f2328" });
    expect(themeColors({ ...DEFAULT_THEME, preset: "nope" })).toEqual({ from: PRESETS.viola!.from, to: PRESETS.viola!.to, fg: "#fff" });
    expect(themeColors({ ...DEFAULT_THEME, preset: "custom", custom: { from: "red", to: "x" } }).from).toBe(PRESETS.viola!.from);
  });
});
