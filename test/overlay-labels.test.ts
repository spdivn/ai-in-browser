import { TOOLS } from "../shared/tools";
import { t, type Key } from "../extension/src/i18n";
import { describe, expect, it } from "vitest";
import { overlayView } from "../extension/src/background/overlay-labels";

describe("overlayView", () => {
  it("targets the ref for element actions", () => {
    expect(overlayView("browser_click", { ref: "e3" })).toEqual({ label: "Click", ref: "e3", click: true });
    expect(overlayView("browser_type", { ref: "e1", text: "x" })).toEqual({ label: "Typing", ref: "e1", click: true });
  });

  it("describes scroll, keys and navigation", () => {
    expect(overlayView("browser_scroll", { direction: "up" })).toEqual({ label: "Scrolling up", ref: null, click: false });
    expect(overlayView("browser_scroll", {})).toEqual({ label: "Scrolling down", ref: null, click: false });
    expect(overlayView("browser_scroll", { ref: "e9" })).toEqual({ label: "Scrolling", ref: "e9", click: false });
    expect(overlayView("browser_press_key", { key: "Enter" })).toEqual({ label: "Key Enter", ref: null, click: false });
    expect(overlayView("browser_navigate", { url: "back" })?.label).toBe("Back");
    expect(overlayView("browser_navigate", { url: "https://a.it" })?.label).toBe("Navigating");
    expect(overlayView("browser_read_page", {})?.label).toBe("Reading the page");
    expect(overlayView("browser_find", { query: '[contenteditable="true"]' })?.label).toBe("Searching");
  });

  it("labels the devtools tools", () => {
    expect(overlayView("browser_evaluate", { code: "1" })?.label).toBe("Running a script");
    expect(overlayView("browser_set_viewport", { width: 402 })?.label).toBe("Resizing");
    expect(overlayView("browser_console", {})?.label).toBe("Reading the console");
    expect(overlayView("browser_network", {})?.label).toBe("Reading the network");
  });

  it("rejects malformed refs and skips tab-level tools", () => {
    expect(overlayView("browser_click", { ref: 'x"]' })?.ref).toBeNull();
    for (const n of ["browser_tabs_list", "browser_tab_select", "browser_tab_new", "browser_tab_close", "browser_screenshot"]) {
      expect(overlayView(n, {})).toBeNull();
    }
  });
});

describe("step wording", () => {
  it("exists for every tool without an overlay, so no raw tool name reaches the chat", () => {
    for (const { name } of TOOLS) if (!overlayView(name, {})) expect(t(`step.${name}` as Key), name).toBeTruthy();
  });
});
