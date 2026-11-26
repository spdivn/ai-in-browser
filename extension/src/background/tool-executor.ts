import type { ToolResult } from "../../../shared/protocol";
import type { PageContext } from "../messages";
import { hideOverlay } from "./overlay";
import { clickRef, editableText, findElements, getPageText, readPage, scrollPage, selectEditable, typeRef, type PageResult } from "./page-scripts";

let targetTabId: number | undefined;

const KEY_CODES: Record<string, number> = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35,
};

const text = (t: string): ToolResult => ({ ok: true, content: [{ type: "text", text: t }] });
const fromPage = (r: PageResult): ToolResult => (r.ok ? text(r.text) : { ok: false, error: r.error });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Only web pages: blocks javascript:, data:, file:, chrome: and other privileged schemes. */
export function webUrl(raw: unknown): string {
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
  if (!res || res.result === undefined) throw new Error("Script non eseguito nella pagina.");
  return res.result as T;
}

/** Resolves when the tab finishes loading. checkNow: also resolve if it is already complete (not for navigations not yet started). */
function waitForLoad(tabId: number, checkNow: boolean, timeoutMs = 15_000): Promise<void> {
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
    if (checkNow) {
      chrome.tabs.get(tabId).then(
        (t) => {
          if (t.status === "complete") done();
        },
        done,
      );
    }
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

/** Types like a real keyboard (trusted input): rich editors (Teams, CKEditor, ProseMirror…) ignore synthetic DOM edits. */
async function insertTrusted(tabId: number, value: string): Promise<boolean> {
  const target = { tabId };
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch {
    return false; // e.g. DevTools already attached
  }
  try {
    await chrome.debugger.sendCommand(target, "Input.insertText", { text: value });
    return true;
  } catch {
    return false;
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

async function typeInto(tabId: number, ref: string, value: string): Promise<ToolResult> {
  const sel = await runInTab(tabId, selectEditable, [ref]);
  if (!sel.ok) return fromPage(await runInTab(tabId, typeRef, [ref, value]));
  const accepted = async () => {
    await sleep(150);
    const r = await runInTab(tabId, editableText, [ref]);
    return r.ok && norm(r.text).includes(norm(value).slice(0, 60));
  };
  await sleep(50); // let the editor sync its selection model
  if ((await insertTrusted(tabId, value)) && (await accepted())) return text(`Testo inserito in ${ref}.`);
  const r = await runInTab(tabId, typeRef, [ref, value]);
  if (r.ok && !(await accepted())) return { ok: false, error: `Il campo ${ref} non ha accettato il testo: prova browser_click sul campo e poi di nuovo browser_type.` };
  return fromPage(r);
}

export interface ToolTarget {
  /** Tab the call will run on (pinned across confirmation). */
  tabId?: number;
  /** URL whose domain governs the permission decision for this call. */
  url?: string;
}

export async function resolveTarget(name: string, args: Record<string, unknown>): Promise<ToolTarget> {
  if (name === "browser_tabs_list") return {};
  if (name === "browser_tab_new") return { url: String(args.url) };
  if (name === "browser_tab_select" || name === "browser_tab_close") {
    const tab = await chrome.tabs.get(Number(args.tabId));
    return { tabId: tab.id, url: tab.url };
  }
  const tab = await targetTab();
  if (name === "browser_navigate" && args.url !== "back" && args.url !== "forward") return { tabId: tab.id, url: String(args.url) };
  return { tabId: tab.id, url: tab.url };
}

export async function getPageContext(): Promise<PageContext> {
  const tab = await targetTab();
  return runInTab(tab.id!, getPageText);
}

/** Screenshot without activating the tab (CDP renders background tabs too). Undefined if unavailable. */
async function captureInBackground(tabId: number, timeoutMs = 4000): Promise<string | undefined> {
  const target = { tabId };
  try {
    await chrome.debugger.attach(target, "1.3");
  } catch {
    return undefined; // e.g. DevTools already attached
  }
  try {
    const shot = chrome.debugger.sendCommand(target, "Page.captureScreenshot", { format: "jpeg", quality: 80 }) as Promise<{ data?: string } | undefined>;
    const timeout = sleep(timeoutMs).then(() => undefined);
    const res = await Promise.race([shot, timeout]).catch(() => undefined);
    return res?.data ? `data:image/jpeg;base64,${res.data}` : undefined;
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

async function captureTab(tabId: number): Promise<string> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) {
    const bg = await captureInBackground(tabId);
    if (bg) return bg;
  }
  // Fallback: briefly activate the tab, then restore the one the user was on.
  const [previous] = tab.active ? [] : await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (!tab.active) {
    await chrome.tabs.update(tabId, { active: true });
    await sleep(150);
  }
  try {
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 80 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(msg)) throw new Error("Troppi screenshot ravvicinati: attendi un secondo e riprova.");
    throw new Error(`Screenshot non riuscito: ${msg}`);
  } finally {
    if (previous?.id !== undefined) await chrome.tabs.update(previous.id, { active: true }).catch(() => {});
  }
}

/** Runs a tool on tabId (pinned by the caller) or, if omitted, on the current target tab. */
export async function executeTool(name: string, args: Record<string, unknown>, tabId?: number): Promise<ToolResult> {
  const tid = async () => tabId ?? (await targetTab()).id!;
  try {
    switch (name) {
      case "browser_tabs_list": {
        const tabs = await chrome.tabs.query({});
        const current = await targetTab().catch(() => undefined);
        return text(tabs.map((t) => `${t.id === current?.id ? "*" : " "} ${t.id}\t${t.title}\t${t.url}`).join("\n"));
      }
      case "browser_tab_select": {
        // Target only: the tab is not brought to the front, so the user keeps their current tab.
        const tab = await chrome.tabs.get(Number(args.tabId));
        if (!tab?.id) return { ok: false, error: "Tab non trovata." };
        targetTabId = tab.id;
        return text(`Tab ${tab.id} selezionata (in background): ${tab.title}`);
      }
      case "browser_get_page_text": {
        const p = await runInTab<PageContext>(await tid(), getPageText);
        return text(`Title: ${p.title}\nURL: ${p.url}\n\n${p.text}`);
      }
      case "browser_read_page":
        return text(await runInTab(await tid(), readPage));
      case "browser_find":
        return text(await runInTab(await tid(), findElements, [String(args.query)]));
      case "browser_screenshot": {
        const id = await tid();
        await hideOverlay(true, id);
        const dataUrl = await captureTab(id);
        return { ok: true, content: [{ type: "image", mimeType: "image/jpeg", data: dataUrl.split(",")[1] }] };
      }
      case "browser_navigate": {
        if (args.url !== "back" && args.url !== "forward") webUrl(args.url);
        const id = await tid();
        const loaded = waitForLoad(id, false);
        if (args.url === "back") await chrome.tabs.goBack(id);
        else if (args.url === "forward") await chrome.tabs.goForward(id);
        else await chrome.tabs.update(id, { url: String(args.url) });
        await loaded;
        const t = await chrome.tabs.get(id);
        return text(`Pagina caricata: ${t.title} (${t.url})`);
      }
      case "browser_click": {
        const r = await runInTab(await tid(), clickRef, [String(args.ref)]);
        await sleep(500);
        return fromPage(r);
      }
      case "browser_type":
        return await typeInto(await tid(), String(args.ref), String(args.text));
      case "browser_press_key":
        await pressKey(await tid(), String(args.key));
        await sleep(300);
        return text(`Tasto ${args.key} premuto.`);
      case "browser_scroll":
        return fromPage(await runInTab(await tid(), scrollPage, [String(args.direction ?? "down"), args.ref ? String(args.ref) : undefined]));
      case "browser_tab_new": {
        const tab = await chrome.tabs.create({ url: webUrl(args.url), active: false });
        targetTabId = tab.id;
        await waitForLoad(tab.id!, true);
        return text(`Nuova tab ${tab.id} aperta in background e selezionata come target.`);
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
