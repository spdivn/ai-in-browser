// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeChrome } from "./chrome-debugger.fake";
import { getLinks, getPageText, getTables, scrollPage } from "../extension/src/background/page-scripts";
import { describeAction } from "../extension/src/background/permissions";
import { overlayView } from "../extension/src/background/overlay-labels";
import { pageTexts } from "../extension/src/background/page-texts";

const tx = pageTexts();

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

let fake: ReturnType<typeof fakeChrome>;
let exec: typeof import("../extension/src/background/tool-executor").executeTool;
let page: Record<string, unknown>;
let replies: Record<string, unknown>;

const textOf = (r: Awaited<ReturnType<typeof exec>>) => (r.ok && r.content[0]!.type === "text" ? r.content[0]!.text : r);
const calls = (method: string) => fake.chrome.debugger.sendCommand.mock.calls.filter((c) => c[1] === method).map((c) => c[2]);

beforeEach(async () => {
  vi.resetModules();
  page = {};
  replies = {};
  fake = fakeChrome(replies);
  fake.chrome.scripting.executeScript.mockImplementation(async ({ func, args }: any) => {
    const r = page[func.name];
    return [{ result: typeof r === "function" ? r(...(args ?? [])) : r }];
  });
  Object.assign(fake.chrome.tabs, { onUpdated: { addListener: vi.fn(), removeListener: vi.fn() } });
  Object.assign(fake.chrome.debugger.onEvent, { removeListener: vi.fn() });
  vi.stubGlobal("chrome", fake.chrome);
  exec = (await import("../extension/src/background/tool-executor")).executeTool;
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("new page scripts", () => {
  it("pages through long text", () => {
    document.body.textContent = "a".repeat(25_000);
    const first = getPageText(tx);
    expect(first.text).toHaveLength(20_000);
    expect(first.total).toBe(25_000);
    const rest = getPageText(tx, first.next);
    expect(first.next! + rest.text.length).toBe(25_000);
    expect(rest.next).toBeUndefined();
  });

  it("lists web links once, filtered", () => {
    document.body.innerHTML = `<a href="https://a.it/x">Uno</a><a href="https://a.it/x">Uno</a><a href="https://b.it/">Due</a><a href="javascript:void 0">no</a>`;
    expect(getLinks(tx, null)).toBe("Uno -> https://a.it/x\nDue -> https://b.it/");
    expect(getLinks(tx, "b.it")).toBe("Due -> https://b.it/");
    expect(getLinks(tx, "zzz")).toBe("No links found.");
  });

  it("renders tables as markdown, escaping pipes", () => {
    document.body.innerHTML = `<table><caption>T</caption><tr><th>a</th><th>b</th></tr><tr><td>1|2</td></tr></table>`;
    expect(getTables(tx)).toBe("Table 1: T\n| a | b |\n| --- | --- |\n| 1\\|2 |  |");
    document.body.innerHTML = "<p>x</p>";
    expect(getTables(tx)).toBe("No tables found.");
  });

  it("scrolls to the ends and sideways", () => {
    const to = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const by = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    expect(scrollPage(tx, "top")).toMatchObject({ ok: true, text: expect.stringContaining("to the top") });
    expect(scrollPage(tx, "right")).toMatchObject({ ok: true, text: expect.stringContaining("right") });
    expect(to).toHaveBeenCalled();
    expect(by).toHaveBeenCalledWith({ left: expect.any(Number), behavior: "auto" });
  });
});

describe("new tool execution", () => {
  it("says where a long page continues", async () => {
    page.getPageText = { url: "u", title: "t", text: "x", selection: "", total: 30_000, next: 19_980 };
    expect(textOf(await exec("browser_get_page_text", {}, 1))).toContain("offset=19980");
  });

  it("double-clicks and right-clicks with trusted events", async () => {
    page.refPoint = { ok: true, x: 3, y: 4 };
    await exec("browser_click", { ref: "e1", button: "double" }, 1);
    expect(calls("Input.dispatchMouseEvent").filter((c: any) => c.type === "mousePressed")).toEqual([
      expect.objectContaining({ clickCount: 1, button: "left" }),
      expect.objectContaining({ clickCount: 2, button: "left" }),
    ]);
    fake.chrome.debugger.sendCommand.mockClear();
    await exec("browser_click", { ref: "e1", button: "right" }, 1);
    expect(calls("Input.dispatchMouseEvent")).toContainEqual(expect.objectContaining({ type: "mousePressed", button: "right" }));
  });

  it("drags with the mouse and turns interception off again", async () => {
    page.dragPoints = { ok: true, from: { x: 0, y: 0 }, to: { x: 10, y: 20 } };
    const r = await exec("browser_drag", { ref: "e1", toRef: "e2" }, 1);
    expect(r.ok).toBe(true);
    expect(calls("Input.setInterceptDrags")).toEqual([{ enabled: true }, { enabled: false }]);
    expect(calls("Input.dispatchMouseEvent").at(-1)).toMatchObject({ type: "mouseReleased", x: 10, y: 20 });
    expect(calls("Input.dispatchDragEvent")).toEqual([]);
    expect(fake.chrome.debugger.attach).toHaveBeenCalledTimes(1);
  });

  it("drops the data of an intercepted HTML5 drag", async () => {
    page.dragPoints = { ok: true, from: { x: 0, y: 0 }, to: { x: 10, y: 20 } };
    fake.chrome.debugger.sendCommand.mockImplementation(async (_t: unknown, method: string, params?: any) => {
      if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved" && params.buttons) fake.emit(1, "Input.dragIntercepted", { data: "D" });
      return {};
    });
    await exec("browser_drag", { ref: "e1", toRef: "e2" }, 1);
    expect(calls("Input.dispatchDragEvent").map((c: any) => [c.type, c.data])).toEqual([
      ["dragEnter", "D"],
      ["dragOver", "D"],
      ["drop", "D"],
    ]);
  });

  it("presses shortcuts and refuses unknown keys and modifiers", async () => {
    expect(textOf(await exec("browser_press_key", { key: "a", modifiers: "Control" }, 1))).toContain("Control+a");
    expect(calls("Input.dispatchKeyEvent")[0]).toMatchObject({ modifiers: 2, code: "KeyA", commands: ["selectAll"] });
    expect(calls("Input.dispatchKeyEvent")[0]).not.toHaveProperty("text");
    fake.chrome.debugger.sendCommand.mockClear();
    await exec("browser_press_key", { key: "7" }, 1);
    expect(calls("Input.dispatchKeyEvent")[0]).toMatchObject({ text: "7", code: "Digit7" });
    expect(await exec("browser_press_key", { key: "F13" }, 1)).toMatchObject({ ok: false, error: expect.stringContaining("Unsupported key") });
    expect(await exec("browser_press_key", { key: "a", modifiers: "Super" }, 1)).toMatchObject({
      ok: false,
      error: expect.stringContaining("Unsupported modifier"),
    });
  });

  it("arms the answer for dialogs opened later, and records them", async () => {
    fake.chrome.debugger.sendCommand.mockImplementation(async (_t: unknown, method: string) => {
      if (method === "Page.handleJavaScriptDialog") throw new Error("No dialog is showing");
      return {};
    });
    expect(textOf(await exec("browser_dialog", { action: "accept", text: "ciao" }, 1))).toContain("accepted");
    fake.chrome.debugger.sendCommand.mockClear();
    fake.emit(1, "Page.javascriptDialogOpening", { type: "prompt", message: "Nome?" });
    expect(calls("Page.handleJavaScriptDialog")).toEqual([{ accept: true, promptText: "ciao" }]);
    expect(textOf(await exec("browser_console", {}, 1))).toBe("[dialog] prompt: Nome? → accepted");
  });

  it("answers a dialog already open on a held tab", async () => {
    expect(textOf(await exec("browser_dialog", { action: "dismiss" }, 1))).toBe("Dialog dismissed.");
    expect(calls("Page.handleJavaScriptDialog")).toEqual([{ accept: false }]);
  });

  it("passes no undefined argument to page scripts (Chrome cannot serialize it)", async () => {
    page.scrollPage = { ok: true, text: "ok" };
    await exec("browser_scroll", {}, 1);
    expect(fake.chrome.scripting.executeScript.mock.calls.at(-1)![0].args.slice(1)).toEqual(["down", null, true]);
  });

  it("captures one element", async () => {
    page.refRect = { ok: true, x: 1, y: 2, width: 3, height: 4 };
    replies["Page.captureScreenshot"] = { data: "SHOT" };
    expect(await exec("browser_screenshot", { ref: "e1" }, 1)).toMatchObject({ ok: true, content: [{ type: "image", data: "SHOT" }] });
    expect(calls("Page.captureScreenshot")[0]).toMatchObject({ clip: { x: 1, y: 2, width: 3, height: 4, scale: 1 } });
  });

  it("filters console lines", async () => {
    await exec("browser_console", {}, 1);
    fake.emit(1, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "alpha" }] });
    fake.emit(1, "Runtime.consoleAPICalled", { type: "log", args: [{ value: "beta" }] });
    expect(textOf(await exec("browser_console", { filter: "BET" }, 1))).toBe("[log] beta");
  });
});

describe("descriptions of the new actions", () => {
  it("show what the user approves", () => {
    const url = "https://a.it/";
    expect(describeAction("browser_click", { ref: "e1", button: "right" }, url)).toContain("Right-click");
    expect(describeAction("browser_drag", { ref: "e1", toRef: "e2" }, url)).toContain("e2");
    expect(describeAction("browser_dialog", { action: "accept", text: "sì" }, url)).toContain('"sì"');
    expect(describeAction("browser_dialog", { action: "dismiss" }, url)).toContain("Dismiss");
    expect(describeAction("browser_press_key", { key: "a", modifiers: "Control" }, url)).toContain("Control+a");
    expect(overlayView("browser_drag", { ref: "e1" })).toMatchObject({ ref: "e1", click: true });
    expect(overlayView("browser_dialog", { action: "accept" })).toBeNull();
  });
});
