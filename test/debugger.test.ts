import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeChrome } from "./chrome-debugger.fake";

let fake: ReturnType<typeof fakeChrome>;
let dbg: typeof import("../extension/src/background/debugger");

beforeEach(async () => {
  vi.resetModules();
  fake = fakeChrome();
  vi.stubGlobal("chrome", fake.chrome);
  dbg = await import("../extension/src/background/debugger");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("debugger session", () => {
  it("withDebugger attaches and detaches around the call, also on errors", async () => {
    await expect(dbg.withDebugger(1, async () => "ok")).resolves.toBe("ok");
    await expect(dbg.withDebugger(1, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(fake.attached.size).toBe(0);
    expect(fake.chrome.debugger.detach).toHaveBeenCalledTimes(2);
  });

  it("reuses a held session without detaching it", async () => {
    await dbg.hold(1);
    await dbg.hold(1);
    await dbg.withDebugger(1, async () => {});
    expect(fake.chrome.debugger.attach).toHaveBeenCalledTimes(1);
    expect(fake.chrome.debugger.detach).not.toHaveBeenCalled();
    expect(dbg.isHeld(1)).toBe(true);
    const methods = fake.chrome.debugger.sendCommand.mock.calls.map((c) => c[1]);
    expect(methods).toEqual(["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"]);
  });

  it("explains a failed attach", async () => {
    fake.chrome.debugger.attach.mockRejectedValueOnce(new Error("Another debugger is already attached"));
    await expect(dbg.hold(1)).rejects.toThrow(/DevTools/);
    expect(dbg.isHeld(1)).toBe(false);
  });

  it("releases on request, after 5 idle minutes and when the user cancels", async () => {
    vi.useFakeTimers();
    await dbg.hold(1);
    await dbg.hold(2);
    await dbg.releaseAll();
    expect(fake.attached.size).toBe(0);

    await dbg.hold(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(dbg.isHeld(1)).toBe(false);
    expect(fake.attached.size).toBe(0);

    await dbg.hold(1);
    fake.userDetach(1);
    expect(dbg.isHeld(1)).toBe(false);
  });

  it("collects console messages, exceptions and log entries", async () => {
    await dbg.hold(1);
    fake.emit(1, "Runtime.consoleAPICalled", {
      type: "error",
      args: [
        { type: "string", value: "bad" },
        { type: "object", description: "Object" },
      ],
    });
    fake.emit(1, "Runtime.exceptionThrown", { exceptionDetails: { text: "Uncaught", exception: { description: "Error: x" } } });
    fake.emit(1, "Log.entryAdded", { entry: { level: "warning", text: "slow", url: "https://a.it/x.js" } });
    fake.emit(2, "Log.entryAdded", { entry: { level: "error", text: "other tab" } });
    expect(dbg.consoleLines(1)).toEqual(["[error] bad Object", "[exception] Error: x", "[warning] slow (https://a.it/x.js)"]);
  });

  it("closes the redirected request with its redirect status", async () => {
    await dbg.hold(1);
    fake.emit(1, "Network.requestWillBeSent", { requestId: "a", type: "Document", request: { method: "GET", url: "https://a.it/old" } });
    fake.emit(1, "Network.requestWillBeSent", {
      requestId: "a",
      type: "Document",
      redirectResponse: { status: 302 },
      request: { method: "GET", url: "https://a.it/new" },
    });
    fake.emit(1, "Network.responseReceived", { requestId: "a", response: { status: 200 } });
    expect(dbg.networkLines(1)).toEqual(["GET 302 Document https://a.it/old", "GET 200 Document https://a.it/new"]);
  });

  it("starts over on a main frame navigation, keeping the new document's requests", async () => {
    await dbg.hold(1);
    const request = (requestId: string, loaderId: string) =>
      fake.emit(1, "Network.requestWillBeSent", { requestId, loaderId, type: "Document", request: { method: "GET", url: `https://a.it/${requestId}` } });
    fake.emit(1, "Log.entryAdded", { entry: { level: "error", text: "old page" } });
    request("old", "L1");
    request("new", "L2");
    fake.emit(1, "Page.frameNavigated", { frame: { id: "child", parentId: "main", loaderId: "L3" } });
    expect(dbg.networkLines(1)).toHaveLength(2);
    fake.emit(1, "Page.frameNavigated", { frame: { id: "main", loaderId: "L2" } });
    expect(dbg.consoleLines(1)).toEqual([]);
    expect(dbg.networkLines(1)).toEqual(["GET pending Document https://a.it/new"]);
  });

  it("collects requests without headers or bodies, keeping the last 500", async () => {
    await dbg.hold(1);
    fake.emit(1, "Network.requestWillBeSent", {
      requestId: "a",
      type: "Fetch",
      request: { method: "POST", url: "https://a.it/api", headers: { Authorization: "secret" } },
    });
    fake.emit(1, "Network.responseReceived", { requestId: "a", response: { status: 404 } });
    fake.emit(1, "Network.requestWillBeSent", { requestId: "b", type: "Image", request: { method: "GET", url: "https://a.it/i.png" } });
    fake.emit(1, "Network.loadingFailed", { requestId: "b", errorText: "net::ERR_FAILED" });
    expect(dbg.networkLines(1)).toEqual(["POST 404 Fetch https://a.it/api", "GET net::ERR_FAILED Image https://a.it/i.png"]);
    for (let i = 0; i < 600; i++)
      fake.emit(1, "Network.requestWillBeSent", { requestId: `r${i}`, type: "XHR", request: { method: "GET", url: `https://a.it/${i}` } });
    expect(dbg.networkLines(1)).toHaveLength(500);
    expect(dbg.networkLines(1).at(-1)).toBe("GET pending XHR https://a.it/599");
  });
});
