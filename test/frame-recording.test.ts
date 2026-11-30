import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { locate } from "../extension/src/background/recording";
import { framePath } from "../extension/src/background/qa-page";

const frames = [
  { frameId: 0, result: "https://a.it/pagina" },
  { frameId: 3, result: "https://pay.it/box?token=SEGRETO" },
  { frameId: 4, result: "https://banca.it/login" },
  { frameId: 5, result: "about:srcdoc" },
];
const excluded = (url?: string) => !!url && !url.startsWith("https://a.it") && !url.startsWith("https://pay.it");

describe("recording inside iframes", () => {
  let injected: { frameIds?: number[]; allFrames?: boolean; args?: unknown[] }[];
  let recording: typeof import("../extension/src/background/user-recording");

  beforeEach(async () => {
    vi.resetModules();
    injected = [];
    vi.stubGlobal("chrome", {
      scripting: {
        executeScript: vi.fn(async (o: { target: { frameIds?: number[]; allFrames?: boolean }; args?: unknown[]; func: { name: string } }) => {
          if (o.func.name === "frameUrl") return o.target.allFrames ? frames : frames.filter((f) => o.target.frameIds?.includes(f.frameId));
          if (o.func.name === "locatorOf") return [{ result: { locator: 'page.getByRole("button", { name: "Paga" })', secret: false, select: false } }];
          if (o.func.name === "framePath") return [{ result: `page.frameLocator("#f${o.target.frameIds![0]}")` }];
          injected.push({ ...o.target, args: o.args });
          return [];
        }),
      },
    });
    recording = await import("../extension/src/background/user-recording");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("listens in every frame but those of excluded sites", async () => {
    await recording.startRecording(1, "https://a.it/pagina", excluded);
    expect(injected.map((i) => [i.frameIds, i.args])).toEqual([0, 3, 5].map((id) => [[id], [true, `page.frameLocator("#f${id}")`]]));
    await recording.pageLoaded(1, "https://a.it/pagina", excluded);
    expect(injected).toHaveLength(6);
    await recording.stopRecording();
    expect(injected.at(-1)).toMatchObject({ allFrames: true, args: [false, "page"] });
  });

  it("reaches a frame element of a tool call through its frame", async () => {
    const found = await locate(1, { ref: "f3e2" });
    expect(found.get("f3e2")!.locator).toBe('page.frameLocator("#f3").getByRole("button", { name: "Paga" })');
  });
});

describe("the way to a frame", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is its chain of iframe elements, from the address of the outermost frame that cannot see its parent", () => {
    const html = { ownerDocument: null as unknown, tagName: "HTML", parentElement: null };
    const doc = { documentElement: html };
    const iframe = { id: "inner", tagName: "IFRAME", ownerDocument: doc, parentElement: null };
    const top = {};
    const crossOrigin = { top, frameElement: null, location: { href: "https://pay.it/box?token=SEGRETO#x" } };
    vi.stubGlobal("CSS", { escape: (v: string) => v });
    vi.stubGlobal("window", { top, frameElement: iframe, parent: crossOrigin });
    expect(framePath()).toBe('page.frames().find((f) => f.url().startsWith("https://pay.it/box"))!.frameLocator("#inner")');
    const page: Record<string, unknown> = {};
    page.top = page;
    vi.stubGlobal("window", { top: page, frameElement: iframe, parent: page });
    expect(framePath()).toBe('page.frameLocator("#inner")');
  });
});
