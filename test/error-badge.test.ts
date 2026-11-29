// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("page error badge", () => {
  let badge: typeof import("../extension/src/background/error-badge");
  let registered: { id: string }[];
  const action = { setBadgeText: vi.fn(async () => {}), setBadgeBackgroundColor: vi.fn(async () => {}), setTitle: vi.fn(async () => {}) };
  const scripting = {
    getRegisteredContentScripts: vi.fn(async () => registered),
    registerContentScripts: vi.fn(async (list: { id: string }[]) => void (registered = list)),
    unregisterContentScripts: vi.fn(async () => void (registered = [])),
  };

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    registered = [];
    vi.stubGlobal("chrome", { action, scripting });
    badge = await import("../extension/src/background/error-badge");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("registers the watching scripts only while the setting is on", async () => {
    await badge.syncErrorWatch(true);
    await badge.syncErrorWatch(true);
    expect(scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    expect(registered).toMatchObject([{ js: ["error-watch.js"], world: "MAIN" }, { js: ["error-relay.js"] }]);
    await badge.syncErrorWatch(false);
    expect(registered).toEqual([]);
  });

  it("counts the errors of each tab and clears them when the page reloads", () => {
    badge.pageError(7, false);
    badge.pageError(7, false);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7, text: "2" });
    badge.clearErrors(7);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7 });
  });

  it("leaves the badge to a confirmation that is waiting, then shows the errors again", () => {
    badge.pageError(7, false);
    badge.showErrors(false);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7 });
    badge.pageError(7, true);
    expect(action.setBadgeText).not.toHaveBeenLastCalledWith({ tabId: 7, text: "2" });
    badge.showErrors(true);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ tabId: 7, text: "2" });
  });

  it("forwards an uncaught error from the page to the extension, without its text", async () => {
    const sendMessage = vi.fn(async () => {});
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    await import("../extension/src/content/error-relay");
    await import("../extension/src/content/error-watch");
    window.dispatchEvent(new ErrorEvent("error", { message: "segreto" }));
    window.dispatchEvent(new Event("unhandledrejection"));
    expect(sendMessage.mock.calls).toEqual([[{ type: "page.error" }], [{ type: "page.error" }]]);
  });
});
