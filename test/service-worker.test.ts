import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const executeTool = vi.fn();
const releaseAll = vi.fn(async () => {});
const forgetTargets = vi.fn();
const unpinTarget = vi.fn();
let tab: { id: number; url: string; pendingUrl?: string };

vi.mock("../extension/src/background/tool-executor", () => ({
  executeTool: (...a: unknown[]) => executeTool(...a),
  getPageContext: vi.fn(),
  forgetTargets: (...a: unknown[]) => forgetTargets(...a),
  unpinTarget: (...a: unknown[]) => unpinTarget(...a),
  pickOnActiveTab: vi.fn(),
  selectedText: vi.fn(),
  webUrl: (u: unknown) => String(u),
  resolveTarget: async (name: string, args: Record<string, unknown>) =>
    name === "browser_navigate" ? { tabId: 1, url: String(args.url), pageUrl: tab.url } : { tabId: 1, url: tab.url },
}));
let entries: Record<string, unknown>[] = [];
vi.mock("../extension/src/background/debugger", () => ({
  releaseAll: () => releaseAll(),
  hold: async () => {},
  networkEntries: () => entries,
  withDebugger: async (_tab: number, fn: (send: unknown) => unknown) => fn(async () => ({ body: '{"ok":1}' })),
}));
vi.mock("../extension/src/background/overlay", () => ({
  armIdle: () => {},
  hideOverlay: async () => {},
  showOverlay: async () => {},
  waitingOverlay: async () => {},
}));
vi.mock("../extension/src/background/targets", () => ({ lookUpTargets: async (_t: unknown, args: unknown) => ({ args, clear: async () => {} }) }));
vi.mock("../extension/src/background/tab-group", () => ({ joinGroup: async () => {} }));
vi.mock("../extension/src/icon", () => ({
  IconAnimator: class {
    start() {}
    stop() {}
  },
  actionIconPainter: () => ({ theme: () => {}, show: () => {} }),
  applyActionIcon: async () => {},
}));

const event = () => {
  const listeners: ((...a: any[]) => void)[] = [];
  return { addListener: (l: (...a: any[]) => void) => listeners.push(l), emit: (...a: unknown[]) => listeners.forEach((l) => l(...a)) };
};
const makePort = (name = "") => {
  const posted: any[] = [];
  return { name, posted, postMessage: (m: unknown) => posted.push(m), onMessage: event(), onDisconnect: event() };
};
type Port = ReturnType<typeof makePort>;

let hubs: Port[];
let panel: Port;
let onConnect: ReturnType<typeof event>;
let stored: Record<string, unknown>;

const flush = () => vi.advanceTimersByTimeAsync(0);
const hub = () => hubs.at(-1)!;
const confirms = () => panel.posted.filter((m) => m.type === "confirm");
const results = (port: Port = hub()) => port.posted.filter((m) => m.type === "tool.result");
const call = async (callId: string, name: string, args: Record<string, unknown> = {}) => {
  hub().onMessage.emit({ type: "tool.call", callId, name, args });
  await flush();
};
const fromPanel = async (m: unknown) => {
  panel.onMessage.emit(m);
  await flush();
};
const prompt = () => fromPanel({ type: "hub", msg: { type: "prompt", blocks: [{ type: "text", text: "go" }] } });

async function boot(perm: Record<string, unknown> = { mode: "ask", allowlist: [] }): Promise<void> {
  vi.resetModules();
  hubs = [];
  stored = { perm };
  onConnect = event();
  const quiet = () => Promise.resolve();
  vi.stubGlobal("chrome", {
    sidePanel: { setPanelBehavior: quiet, open: quiet },
    storage: {
      local: { get: async () => ({ ...stored }), set: async (v: object) => void Object.assign(stored, v) },
      onChanged: event(),
    },
    action: { setBadgeText: quiet },
    scripting: { getRegisteredContentScripts: async () => [] },
    notifications: { create: quiet, clear: quiet, onClicked: event() },
    runtime: {
      id: "ext",
      connectNative: () => (hubs.push(makePort()), hub()),
      getManifest: () => ({ version: "1.0.0" }),
      onConnect,
      onStartup: event(),
      onInstalled: event(),
      onMessage: event(),
    },
    contextMenus: { onClicked: event(), create: () => {}, update: () => {} },
    tabs: { get: async () => ({ ...tab }), query: async () => [{ ...tab, title: "T" }] },
  });
  await import("../extension/src/background/service-worker");
  panel = makePort("sidepanel");
  onConnect.emit(panel);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  tab = { id: 1, url: "https://a.it/" };
  executeTool.mockReset().mockImplementation(async () => ({ ok: true, content: [{ type: "text", text: "ok" }] }));
  releaseAll.mockClear();
  forgetTargets.mockClear();
  unpinTarget.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Stop in the panel", () => {
  it("denies the card that is waiting, so the action cannot run afterwards", async () => {
    await boot();
    await prompt();
    await call("t1", "browser_click", { ref: "e1" });
    expect(confirms()).toHaveLength(1);
    await fromPanel({ type: "hub", msg: { type: "cancel" } });
    await fromPanel({ type: "confirm.reply", id: confirms()[0].id, choice: "allow" });
    expect(executeTool).not.toHaveBeenCalled();
    expect(results()[0].result.ok).toBe(false);
  });

  it("also applies when a new session replaces the one being answered", async () => {
    await boot();
    await prompt();
    await call("t1", "browser_click", { ref: "e1" });
    await fromPanel({ type: "hub", msg: { type: "session.start" } });
    expect(results()[0].result.ok).toBe(false);
    expect(releaseAll).toHaveBeenCalled();
  });

  it("leaves terminal cards alone when no panel answer is running", async () => {
    await boot();
    await call("t1", "browser_click", { ref: "e1" });
    await fromPanel({ type: "hub", msg: { type: "cancel" } });
    expect(results()).toHaveLength(0);
    await fromPanel({ type: "confirm.reply", id: confirms()[0].id, choice: "allow" });
    expect(results()[0].result.ok).toBe(true);
  });
});

describe("excluded sites", () => {
  const excluded = { mode: "all", allowlist: [], blocklist: ["bank.it"] };

  it("cannot be navigated away from", async () => {
    await boot(excluded);
    tab.url = "https://bank.it/account";
    await call("t1", "browser_navigate", { url: "https://a.it/" });
    expect(executeTool).not.toHaveBeenCalled();
    expect(results()[0].result.error).toMatch(/escluso/);
  });

  it("are not read by a call queued before the tab got there", async () => {
    await boot(excluded);
    let release!: () => void;
    executeTool.mockImplementationOnce(() => new Promise((r) => (release = () => r({ ok: true, content: [] }))));
    await call("t1", "browser_click", { ref: "e1" });
    await call("t2", "browser_get_page_text");
    tab.url = "https://bank.it/account";
    release();
    await flush();
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(results().find((m) => m.callId === "t2").result.error).toMatch(/escluso/);
  });
});

describe("host reconnection", () => {
  it("does not hand the result of a dead hub's call to the new one, whose call ids start over", async () => {
    await boot({ mode: "all", allowlist: [] });
    let release!: () => void;
    executeTool.mockImplementationOnce(() => new Promise((r) => (release = () => r({ ok: true, content: [] }))));
    await call("t1", "browser_click", { ref: "e1" });
    const dead = hub();
    dead.onDisconnect.emit();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hub()).not.toBe(dead);
    release();
    await flush();
    expect(results()).toHaveLength(0);
  });
});

describe("history replayed to a reopened panel", () => {
  it("keeps the whole of a long streamed answer", async () => {
    await boot();
    await prompt();
    for (let i = 0; i < 2500; i++)
      hub().onMessage.emit({ type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${i};` } } });
    await flush();
    const second = makePort("sidepanel");
    onConnect.emit(second);
    const replayed = second.posted
      .filter((m) => m.type === "hub" && m.msg.type === "session.update")
      .map((m) => m.msg.update.content.text)
      .join("");
    expect(replayed).toBe(Array.from({ length: 2500 }, (_, i) => `${i};`).join(""));
    expect(second.posted.some((m) => m.type === "user.prompt")).toBe(true);
  });
});

describe("recorded steps", () => {
  it("come back as a Playwright test, and are dropped with the session", async () => {
    await boot({ mode: "all", allowlist: [] });
    // A terminal's call is not part of this chat.
    await call("t0", "browser_navigate", { url: "https://a.it/terminale" });
    hub().onMessage.emit({ type: "tool.call", callId: "t1", name: "browser_navigate", args: { url: "https://a.it/x" }, client: 1, panel: true });
    await flush();
    await fromPanel({ type: "recording.export" });
    expect(panel.posted.at(-1).code).not.toContain("terminale");
    expect(panel.posted.at(-1).code).toContain('await page.goto("https://a.it/x");');
    await fromPanel({ type: "hub", msg: { type: "session.start" } });
    await fromPanel({ type: "recording.export" });
    expect(panel.posted.at(-1)).toEqual({ type: "recording", code: "" });
  });
});

describe("a file from the user's computer", () => {
  const fileRequests = () => panel.posted.filter((m) => m.type === "file.request");

  it("is chosen by the user even in Tutto mode, and nothing runs without it", async () => {
    await boot({ mode: "all", allowlist: [] });
    await call("t1", "browser_request_file", { ref: "e1", file: { name: "forged", data: "x" } });
    expect(fileRequests()).toHaveLength(1);
    expect(executeTool).not.toHaveBeenCalled();
    await fromPanel({ type: "file.reply", id: fileRequests()[0].id, file: null });
    expect(executeTool).not.toHaveBeenCalled();
    expect(results()[0].result.ok).toBe(false);

    const file = { name: "a.txt", mimeType: "text/plain", data: "YQ==" };
    await call("t2", "browser_request_file", { ref: "e1" });
    await fromPanel({ type: "file.reply", id: fileRequests()[1].id, file });
    expect(executeTool.mock.calls[0]![1]).toEqual({ ref: "e1", file });
  });
});

describe("the checks of a QA case", () => {
  const ran = () => executeTool.mock.calls.map((c) => c[0]);
  const done = async (stopReason = "end_turn") => {
    hub().onMessage.emit({ type: "prompt.done", stopReason });
    await flush();
  };
  const arm = async () => {
    await boot();
    await fromPanel({ type: "suite.checks", checks: ["text=Ordine", "noConsoleErrors", "boh"] });
    await prompt();
  };

  it("start recording before the case and run when the answer ends, before the panel is told", async () => {
    await arm();
    expect(ran()).toEqual(["browser_console"]);
    executeTool.mockImplementation(async (_n: string, args: { text?: string }) => (args.text ? { ok: false, error: "no" } : { ok: true, content: [] }));
    await done();
    expect(ran()).toEqual(["browser_console", "browser_assert", "browser_assert"]);
    const types = panel.posted.map((m) => m.type);
    expect(panel.posted[types.indexOf("suite.checked")].results).toEqual([
      { check: "text=Ordine", ok: false },
      { check: "noConsoleErrors", ok: true },
      { check: "boh", ok: false },
    ]);
    expect(panel.posted[types.indexOf("suite.checked")]).not.toHaveProperty("screenshot");
    expect(types.indexOf("suite.checked")).toBeLessThan(panel.posted.map((m) => m.msg?.type).lastIndexOf("prompt.done"));
    await done();
    expect(ran()).toHaveLength(3);
  });

  it("do not run after a cancelled answer", async () => {
    await arm();
    await done("cancelled");
    await done();
    expect(ran()).toEqual(["browser_console"]);
  });

  it("are forgotten by a new session and by a host that went away", async () => {
    await arm();
    await fromPanel({ type: "hub", msg: { type: "session.start" } });
    await done();
    expect(ran()).toEqual(["browser_console"]);
    await fromPanel({ type: "suite.checks", checks: ["text=x"] });
    hub().onDisconnect.emit();
    await vi.advanceTimersByTimeAsync(60_000);
    await done();
    expect(ran()).toEqual(["browser_console"]);
  });
});

describe("files the user asks for", () => {
  it("puts the text response bodies in the HAR", async () => {
    await boot();
    entries = [{ n: 1, id: "r", loader: "l", method: "GET", url: "https://a.it/x", type: "XHR", status: "200", mimeType: "application/json" }];
    await fromPanel({ type: "har.export" });
    await vi.advanceTimersByTimeAsync(2000);
    const har = JSON.parse(panel.posted.find((m) => m.type === "har.result").har);
    expect(har.log.entries[0].response.content.text).toBe('{"ok":1}');
  });

  it("leaves the screenshot out of a bug report on request", async () => {
    await boot();
    await fromPanel({ type: "bug.report", screenshot: false });
    expect(executeTool.mock.calls.map((c) => c[0])).not.toContain("browser_screenshot");
    expect(panel.posted.find((m) => m.type === "bug.report.result").markdown).toContain("Non disponibile.");
  });
});

describe("what a terminal session leaves on a tab", () => {
  const gone = async (client: number) => {
    hub().onMessage.emit({ type: "client.gone", client });
    await flush();
  };
  const from = async (client: number) => {
    hub().onMessage.emit({ type: "tool.call", callId: `c${client}`, name: "browser_tabs_list", args: {}, client });
    await flush();
  };

  it("is released when the last client that used the browser goes away", async () => {
    await boot();
    await from(1);
    await from(2);
    await gone(1);
    await gone(9);
    expect(releaseAll).not.toHaveBeenCalled();
    await gone(2);
    expect(releaseAll).toHaveBeenCalledTimes(1);
  });

  it("is not tied to the panel's own MCP connection, which lives as long as the panel", async () => {
    await boot();
    await from(1);
    hub().onMessage.emit({ type: "tool.call", callId: "p", name: "browser_tabs_list", args: {}, client: 2, panel: true });
    await flush();
    await gone(1);
    expect(releaseAll).toHaveBeenCalledTimes(1);
  });

  it("is not released under an answer of the panel", async () => {
    await boot();
    await from(1);
    await prompt();
    await gone(1);
    expect(releaseAll).not.toHaveBeenCalled();
  });
});

describe("a permission request of Copilot", () => {
  it("reaches the panel with its arguments", async () => {
    await boot();
    hub().onMessage.emit({ type: "permission.request", requestId: 1, title: "create_issue", detail: '{"a":1}', options: [] });
    await flush();
    expect(panel.posted.find((m) => m.type === "permission")).toMatchObject({ title: "create_issue", detail: '{"a":1}' });
  });
});

describe("running a suite", () => {
  const ran = () => executeTool.mock.calls.map((c) => c[0]);

  it("pictures the page after each case, when asked", async () => {
    await boot();
    executeTool.mockImplementation(async () => ({ ok: true, content: [{ type: "image", mimeType: "image/jpeg", data: "X" }] }));
    await fromPanel({ type: "suite.checks", checks: [], screenshot: true });
    await prompt();
    hub().onMessage.emit({ type: "prompt.done", stopReason: "end_turn" });
    await flush();
    expect(ran()).toEqual(["browser_screenshot"]);
    expect(panel.posted.find((m) => m.type === "suite.checked")).toEqual({ type: "suite.checked", results: [], screenshot: "data:image/jpeg;base64,X" });
  });

  it("opens the starting page first, under the usual permissions, and keeps it among the steps", async () => {
    await boot({ mode: "all", allowlist: [] });
    await fromPanel({ type: "suite.start", url: "https://a.it/inizio" });
    expect(ran()).toEqual(["browser_navigate"]);
    expect(panel.posted.find((m) => m.type === "suite.started")).toEqual({ type: "suite.started" });
    await fromPanel({ type: "recording.export" });
    expect(panel.posted.at(-1).code).toContain("https://a.it/inizio");
  });

  it("says why when the starting page cannot be opened", async () => {
    await boot({ mode: "readonly", allowlist: [] });
    await fromPanel({ type: "suite.start", url: "https://a.it/inizio" });
    expect(ran()).toEqual([]);
    expect(panel.posted.find((m) => m.type === "suite.started").error).toBeTruthy();
  });
});

describe("after the extension is installed or updated", () => {
  it("puts the selection button back in the tabs already open, whose old one is disconnected", async () => {
    await boot();
    const injected: unknown[] = [];
    Object.assign(chrome.tabs, { query: vi.fn(async () => [{ id: 3 }, { id: 4 }]) });
    chrome.scripting.executeScript = vi.fn(async (o: unknown) => {
      injected.push(o);
      if (injected.length === 1) throw new Error("Cannot access contents of the page");
      return [];
    }) as never;
    (chrome.runtime.onInstalled as unknown as { emit: () => void }).emit();
    await flush();
    expect(chrome.tabs.query).toHaveBeenCalledWith({ url: ["http://*/*", "https://*/*"] });
    expect(injected).toEqual([3, 4].map((tabId) => ({ target: { tabId }, files: ["selection-button.js"] })));
  });
});

describe("the tab of each session", () => {
  it("is chosen by who calls, and released when that one is done", async () => {
    await boot({ mode: "all", allowlist: [] });
    hub().onMessage.emit({ type: "tool.call", callId: "t1", name: "browser_click", args: { ref: "e1" }, client: 3 });
    await flush();
    hub().onMessage.emit({ type: "tool.call", callId: "t2", name: "browser_click", args: { ref: "e1" }, client: 4, panel: true });
    await flush();
    expect(executeTool.mock.calls.map((c) => c[4])).toEqual(["client:3", "panel"]);
    hub().onMessage.emit({ type: "client.gone", client: 3 });
    await flush();
    expect(forgetTargets).toHaveBeenCalledWith("client:3");
    hub().onMessage.emit({ type: "prompt.done", stopReason: "end_turn" });
    await flush();
    expect(unpinTarget).toHaveBeenCalledWith("panel");
  });
});
