import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeChrome } from "./chrome-debugger.fake";

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

let fake: ReturnType<typeof fakeChrome>;
let exec: typeof import("../extension/src/background/tool-executor").executeTool;
let replies: Record<string, unknown>;

const calls = (method: string) => fake.chrome.debugger.sendCommand.mock.calls.filter((c) => c[1] === method).map((c) => c[2]);
const textOf = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await exec(name, args, 1);
  if (!r.ok) throw new Error(r.error);
  return r.content[0].type === "text" ? r.content[0].text : r.content[0].data;
};

beforeEach(async () => {
  vi.resetModules();
  replies = {};
  fake = fakeChrome(replies);
  vi.stubGlobal("chrome", fake.chrome);
  exec = (await import("../extension/src/background/tool-executor")).executeTool;
});
afterEach(() => vi.unstubAllGlobals());

describe("browser_evaluate", () => {
  it("returns primitive values as JSON", async () => {
    replies["Runtime.evaluate"] = { result: { type: "object", value: { w: 402 } } };
    await expect(textOf("browser_evaluate", { code: "({w: innerWidth})" })).resolves.toBe('{"w":402}');
    expect(calls("Runtime.evaluate")[0]).toMatchObject({ expression: "({w: innerWidth})", awaitPromise: true, replMode: true });
    expect(fake.chrome.debugger.attach).toHaveBeenCalledTimes(1);
  });

  it("handles undefined and truncates long results", async () => {
    replies["Runtime.evaluate"] = { result: { type: "undefined" } };
    await expect(textOf("browser_evaluate", { code: "void 0" })).resolves.toBe("undefined");
    replies["Runtime.evaluate"] = { result: { type: "string", value: "x".repeat(30_000) } };
    expect((await textOf("browser_evaluate", { code: "s" })).length).toBeLessThan(20_100);
  });

  it("serializes objects in the page, so DOMRect and friends are not empty", async () => {
    replies["Runtime.evaluate"] = { result: { type: "object", className: "DOMRect", description: "DOMRect", objectId: "o1" } };
    replies["Runtime.callFunctionOn"] = { result: { type: "string", value: '{"width":100}' } };
    await expect(textOf("browser_evaluate", { code: "el.getBoundingClientRect()" })).resolves.toBe('{"width":100}');
    expect(calls("Runtime.callFunctionOn")[0]).toMatchObject({ objectId: "o1", returnByValue: true });
  });

  it("falls back to the description for unserializable objects", async () => {
    replies["Runtime.evaluate"] = { result: { type: "function", description: "function f() {}", objectId: "o1" } };
    replies["Runtime.callFunctionOn"] = { result: { type: "undefined" } };
    await expect(textOf("browser_evaluate", { code: "f" })).resolves.toBe("function f() {}");
  });

  it("awaits a promise given as last expression, which replMode alone returns as is", async () => {
    replies["Runtime.evaluate"] = { result: { type: "object", subtype: "promise", objectId: "p1" } };
    replies["Runtime.awaitPromise"] = { result: { type: "string", value: "done" } };
    await expect(textOf("browser_evaluate", { code: "fetch(u).then(f)" })).resolves.toBe('"done"');
    expect(calls("Runtime.awaitPromise")[0]).toMatchObject({ promiseObjectId: "p1" });
  });

  it("reports exceptions as errors", async () => {
    replies["Runtime.evaluate"] = { result: {}, exceptionDetails: { text: "Uncaught", exception: { description: "ReferenceError: nope" } } };
    await expect(exec("browser_evaluate", { code: "nope" }, 1)).resolves.toEqual({ ok: false, error: "ReferenceError: nope" });
  });
});

describe("browser_set_viewport", () => {
  it("emulates the width, keeps the session and resets without a width", async () => {
    await textOf("browser_set_viewport", { width: 402 });
    await textOf("browser_set_viewport", { width: 1440, height: 800 });
    expect(calls("Emulation.setDeviceMetricsOverride")).toEqual([
      { width: 402, height: 900, deviceScaleFactor: 1, mobile: true },
      { width: 1440, height: 800, deviceScaleFactor: 1, mobile: false },
    ]);
    expect(fake.attached.has(1)).toBe(true);
    await textOf("browser_set_viewport");
    expect(calls("Emulation.clearDeviceMetricsOverride")).toHaveLength(1);
  });

  it("rejects absurd sizes", async () => {
    await expect(exec("browser_set_viewport", { width: 50 }, 1)).resolves.toMatchObject({ ok: false });
    expect(fake.chrome.debugger.attach).not.toHaveBeenCalled();
  });
});

describe("browser_screenshot", () => {
  it("captures the whole page, capped in height", async () => {
    replies["Page.getLayoutMetrics"] = { cssContentSize: { width: 402, height: 20_000 } };
    fake.chrome.scripting.executeScript.mockResolvedValue([{ result: { width: 402, height: 800, extra: 0, dpr: 2 } }]);
    replies["Page.captureScreenshot"] = { data: "FULL" };
    const r = await exec("browser_screenshot", { area: "full" }, 1);
    expect(r).toMatchObject({ ok: true, content: [{ type: "image", data: "FULL" }, { type: "text" }] });
    expect(calls("Page.captureScreenshot")[0]).toMatchObject({ captureBeyondViewport: true, clip: { x: 0, y: 0, width: 402, height: 4000, scale: 1 } });
  });

  it("grows the viewport around an inner scroll container, then restores the emulated one", async () => {
    replies["Page.getLayoutMetrics"] = { cssContentSize: { width: 402, height: 2100 } };
    replies["Page.captureScreenshot"] = { data: "FULL" };
    await textOf("browser_set_viewport", { width: 402 });
    fake.chrome.scripting.executeScript.mockResolvedValue([{ result: { width: 402, height: 900, extra: 1200, dpr: 1 } }]);
    await exec("browser_screenshot", { area: "full" }, 1);
    expect(calls("Emulation.setDeviceMetricsOverride").slice(1)).toEqual([
      { width: 402, height: 2100, deviceScaleFactor: 1, mobile: true },
      { width: 402, height: 900, deviceScaleFactor: 1, mobile: true },
    ]);
  });

  it("clears the temporary viewport even when the capture fails", async () => {
    fake.chrome.scripting.executeScript.mockResolvedValue([{ result: { width: 1409, height: 800, extra: 20_000, dpr: 2 } }]);
    replies["Page.getLayoutMetrics"] = { cssContentSize: { width: 1409, height: 4000 } };
    fake.chrome.debugger.sendCommand.mockImplementation(async (_t, method) => {
      if (method === "Page.captureScreenshot") throw new Error("boom");
      return replies[method] ?? {};
    });
    await expect(exec("browser_screenshot", { area: "full" }, 1)).resolves.toEqual({ ok: false, error: "boom" });
    expect(calls("Emulation.setDeviceMetricsOverride")).toEqual([{ width: 1409, height: 4000, deviceScaleFactor: 0, mobile: false }]);
    expect(calls("Emulation.clearDeviceMetricsOverride")).toHaveLength(1);
  });

  it("uses CDP on the active tab while a viewport is emulated", async () => {
    replies["Page.captureScreenshot"] = { data: "CDP" };
    await expect(textOf("browser_screenshot")).resolves.toBe("VISIBLE");
    await textOf("browser_set_viewport", { width: 402 });
    await expect(textOf("browser_screenshot")).resolves.toBe("CDP");
  });
});

describe("browser_console and browser_network", () => {
  it("keeps the newest whole lines when too long", async () => {
    await textOf("browser_console");
    for (let i = 0; i < 100; i++) fake.emit(1, "Log.entryAdded", { entry: { level: "error", text: `${i} ${"x".repeat(500)}` } });
    const lines = (await textOf("browser_console")).split("\n");
    expect(lines[0]).toMatch(/omesse/);
    expect(lines[1]).toMatch(/^\[error\] \d+ x{500}$/);
    expect(lines.at(-1)).toMatch(/^\[error\] 99 /);
  });

  it("lists what was recorded", async () => {
    await expect(textOf("browser_console")).resolves.toMatch(/Nessun messaggio/);
    fake.emit(1, "Log.entryAdded", { entry: { level: "error", text: "bad" } });
    await expect(textOf("browser_console")).resolves.toBe("[error] bad");
    await expect(textOf("browser_network")).resolves.toMatch(/ricarica la pagina/);
  });
});
