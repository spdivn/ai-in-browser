import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeChrome } from "./chrome-debugger.fake";

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

describe("the tab each session works on", () => {
  let tools: typeof import("../extension/src/background/tool-executor");
  let active: number;
  /** The tab a session's next call would touch. */
  const tabOf = async (session: string) => (await tools.resolveTarget("browser_click", { ref: "e1" }, session)).tabId;
  const select = (tabId: number, session: string) => tools.executeTool("browser_tab_select", { tabId }, tabId, undefined, session);

  beforeEach(async () => {
    vi.resetModules();
    active = 1;
    const fake = fakeChrome();
    const tab = (id: number) => ({ id, url: `https://${id}.example/`, title: `T${id}` });
    fake.chrome.tabs.query = vi.fn(async () => [tab(active)]) as any;
    Object.assign(fake.chrome.tabs, { get: vi.fn(async (id: number) => tab(id)) });
    vi.stubGlobal("chrome", fake.chrome);
    tools = await import("../extension/src/background/tool-executor");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("stays the same when the user switches tab", async () => {
    expect(await tabOf("panel")).toBe(1);
    active = 2;
    expect(await tabOf("panel")).toBe(1);
    expect(await tabOf("client:1")).toBe(2);
  });

  it("is selected for one session only", async () => {
    await select(5, "client:1");
    expect(await tabOf("client:1")).toBe(5);
    expect(await tabOf("panel")).toBe(1);
  });

  it("follows the active tab again after an answer, unless it was selected", async () => {
    await tabOf("panel");
    active = 2;
    tools.unpinTarget("panel");
    expect(await tabOf("panel")).toBe(2);
    await select(5, "panel");
    tools.unpinTarget("panel");
    expect(await tabOf("panel")).toBe(5);
  });

  it("is forgotten with its session", async () => {
    await select(5, "client:1");
    await select(6, "panel");
    tools.forgetTargets("client:1");
    expect(await tabOf("client:1")).toBe(1);
    expect(await tabOf("panel")).toBe(6);
    tools.forgetTargets();
    expect(await tabOf("panel")).toBe(1);
  });
});
