import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRef, prefixRefs, refsOf } from "../extension/src/background/frames";
import { fakeChrome } from "./chrome-debugger.fake";

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

describe("frame refs", () => {
  it("are parsed, collected and prefixed", () => {
    expect(parseRef("e4")).toEqual({ frameId: 0, local: "e4" });
    expect(parseRef("f12e4")).toEqual({ frameId: 12, local: "e4" });
    expect(parseRef("boh")).toEqual({ frameId: 0, local: "boh" });
    expect(refsOf({ ref: "e1", toRef: "e2", fields: [{ ref: "f3e1" }] })).toEqual(["e1", "e2", "f3e1"]);
    expect(prefixRefs('[e1] button "[e2]"\n[e3] link "x"', 7)).toBe('[f7e1] button "[e2]"\n[f7e3] link "x"');
  });
});

describe("tools on frame refs", () => {
  let tools: typeof import("../extension/src/background/tool-executor");
  let frameHref: string | undefined;

  beforeEach(async () => {
    vi.resetModules();
    const fake = fakeChrome();
    frameHref = "https://pay.example/x";
    fake.chrome.scripting.executeScript.mockImplementation(async () => [{ result: frameHref }]);
    fake.chrome.tabs.query = vi.fn(async () => [{ id: 1, url: "https://shop.it/" }]) as any;
    Object.assign(fake.chrome.tabs, { get: vi.fn(async () => ({ id: 1, url: "https://shop.it/" })) });
    vi.stubGlobal("chrome", fake.chrome);
    tools = await import("../extension/src/background/tool-executor");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("are judged by the frame's address, about:blank by the page's", async () => {
    expect(await tools.resolveTarget("browser_click", { ref: "f5e1" })).toEqual({
      tabId: 1,
      url: "https://pay.example/x",
      frameId: 5,
      pageUrl: "https://shop.it/",
    });
    frameHref = "about:srcdoc";
    expect((await tools.resolveTarget("browser_click", { ref: "f5e1" })).url).toBe("https://shop.it/");
    frameHref = undefined;
    await expect(tools.resolveTarget("browser_click", { ref: "f5e1" })).rejects.toThrow("Frame non più disponibile");
  });

  it("cannot straddle frames, nor use trusted mouse input", async () => {
    await expect(tools.resolveTarget("browser_fill_form", { fields: [{ ref: "e1" }, { ref: "f5e1" }] })).rejects.toThrow("stesso frame");
    for (const [name, args] of [
      ["browser_hover", { ref: "f5e1" }],
      ["browser_click", { ref: "f5e1", button: "right" }],
      ["browser_screenshot", { ref: "f5e1" }],
    ] as const) {
      expect(await tools.executeTool(name, args, 1)).toMatchObject({ ok: false, error: expect.stringContaining("iframe") });
    }
  });
});
