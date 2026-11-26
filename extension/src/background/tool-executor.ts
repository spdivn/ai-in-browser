import type { ToolResult } from "../../../shared/protocol";
import type { PageContext } from "../messages";
import { clickRef, findElements, getPageText, readPage, scrollPage, typeRef, type PageResult } from "./page-scripts";

let targetTabId: number | undefined;

const KEY_CODES: Record<string, number> = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35,
};

const text = (t: string): ToolResult => ({ ok: true, content: [{ type: "text", text: t }] });
const fromPage = (r: PageResult): ToolResult => (r.ok ? text(r.text) : { ok: false, error: r.error });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Only web pages: blocks javascript:, data:, file:, chrome: and other privileged schemes. */
function webUrl(raw: unknown): string {
  const url = String(raw);
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new Error(`URL non valido: ${url}`);
  }
  if (protocol !== "http:" && protocol !== "https:" && url !== "about:blank") throw new Error(`Schema URL non consentito: ${protocol} (solo http/https).`);
  return url;
}

export async function targetTab(): Promise<chrome.tabs.Tab> {
  if (targetTabId !== undefined) {
    try {
      return await chrome.tabs.get(targetTabId);
    } catch {
      targetTabId = undefined;
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error("Nessuna tab attiva.");
  return tab;
}

async function runInTab<T>(tabId: number, func: (...args: any[]) => T, args: unknown[] = []): Promise<T> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args } as any);
  return res.result as T;
}

function waitForLoad(tabId: number, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    const listener = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (id === tabId && info.status === "complete") done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function pressKey(tabId: number, key: string): Promise<void> {
  const code = KEY_CODES[key];
  if (code === undefined) throw new Error(`Tasto non supportato: ${key}`);
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    const base = { key, code: key, windowsVirtualKeyCode: code };
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { ...base, type: "keyDown", ...(key === "Enter" ? { text: "\r" } : {}) });
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

/** URL whose domain governs the permission decision for this call. */
export async function resolveToolUrl(name: string, args: Record<string, unknown>): Promise<string | undefined> {
  if (name === "browser_tabs_list") return undefined;
  if (name === "browser_tab_new") return String(args.url);
  if (name === "browser_navigate" && args.url !== "back" && args.url !== "forward") return String(args.url);
  if (name === "browser_tab_select" || name === "browser_tab_close") return (await chrome.tabs.get(Number(args.tabId))).url;
  return (await targetTab()).url;
}

export async function getPageContext(): Promise<PageContext> {
  const tab = await targetTab();
  return runInTab(tab.id!, getPageText);
}

export async function executeTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    switch (name) {
      case "browser_tabs_list": {
        const tabs = await chrome.tabs.query({});
        const current = await targetTab().catch(() => undefined);
        return text(tabs.map((t) => `${t.id === current?.id ? "*" : " "} ${t.id}\t${t.title}\t${t.url}`).join("\n"));
      }
      case "browser_tab_select": {
        const tab = await chrome.tabs.update(Number(args.tabId), { active: true });
        if (!tab?.id) return { ok: false, error: "Tab non trovata." };
        await chrome.windows.update(tab.windowId, { focused: true });
        targetTabId = tab.id;
        return text(`Tab ${tab.id} selezionata: ${tab.title}`);
      }
      case "browser_get_page_text": {
        const p = await getPageContext();
        return text(`Title: ${p.title}\nURL: ${p.url}\n\n${p.text}`);
      }
      case "browser_read_page":
        return text(await runInTab((await targetTab()).id!, readPage));
      case "browser_find":
        return text(await runInTab((await targetTab()).id!, findElements, [String(args.query)]));
      case "browser_screenshot": {
        const tab = await targetTab();
        if (!tab.active) await chrome.tabs.update(tab.id!, { active: true });
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
        return { ok: true, content: [{ type: "image", mimeType: "image/png", data: dataUrl.split(",")[1] }] };
      }
      case "browser_navigate": {
        if (args.url !== "back" && args.url !== "forward") webUrl(args.url);
        const tab = await targetTab();
        const loaded = waitForLoad(tab.id!);
        if (args.url === "back") await chrome.tabs.goBack(tab.id!);
        else if (args.url === "forward") await chrome.tabs.goForward(tab.id!);
        else await chrome.tabs.update(tab.id!, { url: String(args.url) });
        await loaded;
        const t = await chrome.tabs.get(tab.id!);
        return text(`Pagina caricata: ${t.title} (${t.url})`);
      }
      case "browser_click": {
        const r = await runInTab((await targetTab()).id!, clickRef, [String(args.ref)]);
        await sleep(500);
        return fromPage(r);
      }
      case "browser_type":
        return fromPage(await runInTab((await targetTab()).id!, typeRef, [String(args.ref), String(args.text)]));
      case "browser_press_key":
        await pressKey((await targetTab()).id!, String(args.key));
        await sleep(300);
        return text(`Tasto ${args.key} premuto.`);
      case "browser_scroll":
        return fromPage(await runInTab((await targetTab()).id!, scrollPage, [String(args.direction ?? "down"), args.ref ? String(args.ref) : undefined]));
      case "browser_tab_new": {
        const tab = await chrome.tabs.create({ url: webUrl(args.url) });
        targetTabId = tab.id;
        await waitForLoad(tab.id!);
        return text(`Nuova tab ${tab.id} aperta e selezionata.`);
      }
      case "browser_tab_close": {
        const id = Number(args.tabId);
        await chrome.tabs.remove(id);
        if (targetTabId === id) targetTabId = undefined;
        return text(`Tab ${id} chiusa.`);
      }
      default:
        return { ok: false, error: `Tool sconosciuto: ${name}` };
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
