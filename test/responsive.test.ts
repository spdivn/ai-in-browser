import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeAction } from "../extension/src/background/permissions";
import { toolByName } from "../shared/tools";
import { fakeChrome } from "./chrome-debugger.fake";

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));
const baselines = new Map<string, string>();
vi.mock("../extension/src/background/visual", () => ({
  saveBaseline: async (name: string, url: string) => void baselines.set(name, url),
  baselineOf: async (name: string) => baselines.get(name),
  compare: async () => ({ percent: 1.5, sizes: "375×900", image: "data:image/jpeg;base64,DIFF" }),
}));

describe("browser_responsive", () => {
  let fake: ReturnType<typeof fakeChrome>;
  let exec: typeof import("../extension/src/background/tool-executor").executeTool;
  const calls = (method: string) => fake.chrome.debugger.sendCommand.mock.calls.filter((c) => c[1] === method).map((c) => c[2]);
  const texts = (r: Awaited<ReturnType<typeof exec>>) => (r.ok ? r.content.flatMap((c) => (c.type === "text" ? [c.text] : [])) : []);

  beforeEach(async () => {
    vi.resetModules();
    baselines.clear();
    fake = fakeChrome({ "Page.captureScreenshot": { data: "SHOT" } });
    vi.stubGlobal("chrome", fake.chrome);
    exec = (await import("../extension/src/background/tool-executor")).executeTool;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is an action: it resizes the page", () => {
    expect(toolByName("browser_responsive")?.kind).toBe("action");
    expect(describeAction("browser_responsive", { action: "capture" }, "https://a.it/")).toContain("375, 768, 1440");
  });

  it("captures the default widths and puts the viewport back", async () => {
    const result = await exec("browser_responsive", { action: "capture" }, 1);
    expect(calls("Emulation.setDeviceMetricsOverride").map((p: any) => p.width)).toEqual([375, 768, 1440]);
    expect(calls("Emulation.clearDeviceMetricsOverride")).toHaveLength(1);
    expect(texts(result)).toEqual(["375 px", "768 px", "1440 px"]);
    expect(result.ok && result.content.filter((c) => c.type === "image")).toHaveLength(3);
  });

  it("restores the viewport that was emulated before", async () => {
    await exec("browser_set_viewport", { width: 1000 }, 1);
    await exec("browser_responsive", { action: "capture", widths: "400" }, 1);
    expect(calls("Emulation.setDeviceMetricsOverride").map((p: any) => p.width)).toEqual([1000, 400, 1000]);
  });

  it("saves a baseline per width and compares against it", async () => {
    await exec("browser_responsive", { action: "save", name: "home", widths: "375" }, 1);
    expect([...baselines.keys()]).toEqual(["https://a.it|home@375"]);
    const result = await exec("browser_responsive", { action: "compare", name: "home", widths: "375,768" }, 1);
    expect(texts(result)).toEqual(["375 px: 1.5% di pixel diversi (375×900).", "768 px: nessun riferimento salvato."]);
  });

  it("refuses bad widths and a comparison without a name", async () => {
    for (const args of [{ action: "capture", widths: "10" }, { action: "capture", widths: "300,400,500,600,700,800" }, { action: "save" }]) {
      await expect(exec("browser_responsive", args, 1)).resolves.toMatchObject({ ok: false });
    }
    expect(calls("Emulation.setDeviceMetricsOverride")).toHaveLength(0);
  });
});
