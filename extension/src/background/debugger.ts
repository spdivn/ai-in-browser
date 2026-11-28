/** The only user of chrome.debugger: one-off sessions, plus held ones for viewport emulation, console and network. */

const IDLE_MS = 5 * 60_000;
const MAX_ENTRIES = 500;
const MAX_LINE = 1000;

export interface Viewport {
  width: number;
  height: number;
  mobile: boolean;
}

interface NetworkEntry {
  id: string;
  loader: string;
  method: string;
  url: string;
  type: string;
  status: string;
}

interface Session {
  console: string[];
  network: NetworkEntry[];
  viewport?: Viewport;
  dialog?: DialogAnswer;
}

/** How to answer the dialogs a held tab opens. */
export interface DialogAnswer {
  accept: boolean;
  promptText?: string;
}

export type Send = <T = any>(method: string, params?: Record<string, unknown>) => Promise<T>;

const held = new Map<number, Session>();
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let listening = false;

const sender =
  (tabId: number): Send =>
  async (method, params) =>
    (await chrome.debugger.sendCommand({ tabId }, method, params)) as any;

async function attach(tabId: number): Promise<void> {
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Impossibile collegare il debugger alla tab (DevTools aperto?): ${msg}`, { cause: e });
  }
}

const detach = (tabId: number) => chrome.debugger.detach({ tabId }).catch(() => {});

function armIdle(): void {
  clearTimeout(idleTimer);
  idleTimer = held.size ? setTimeout(() => void releaseAll(), IDLE_MS) : undefined;
}

function push<T>(list: T[], item: T): void {
  list.push(item);
  if (list.length > MAX_ENTRIES) list.shift();
}

const argText = (a: any): string =>
  a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : String(a.description ?? a.type);

function onEvent(source: chrome.debugger.Debuggee, method: string, params: any): void {
  const s = source.tabId === undefined ? undefined : held.get(source.tabId);
  if (!s) return;
  const log = (line: string) => push(s.console, line.slice(0, MAX_LINE));
  const request = () => [...s.network].reverse().find((r) => r.id === params.requestId);
  switch (method) {
    case "Page.javascriptDialogOpening": {
      const answer = s.dialog;
      const outcome = !answer ? "senza risposta" : answer.accept ? "accettata" : "annullata";
      log(`[dialog] ${params.type}: ${params.message} → ${outcome}`);
      if (answer) void sender(source.tabId!)("Page.handleJavaScriptDialog", { ...answer }).catch(() => {});
      break;
    }
    case "Page.frameNavigated":
      // New document in the main frame: drop the old page's entries. Its own requests are already in, under its loaderId.
      if (!params.frame.parentId) {
        s.console.length = 0;
        s.network = s.network.filter((r) => r.loader === params.frame.loaderId);
      }
      break;
    case "Runtime.consoleAPICalled":
      log(`[${params.type}] ${params.args.map(argText).join(" ")}`);
      break;
    case "Runtime.exceptionThrown":
      log(`[exception] ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
      break;
    case "Log.entryAdded":
      log(`[${params.entry.level}] ${params.entry.text}${params.entry.url ? ` (${params.entry.url})` : ""}`);
      break;
    case "Network.requestWillBeSent": {
      // A redirect reuses the requestId: close the previous hop first.
      const previous = params.redirectResponse && request();
      if (previous) previous.status = String(params.redirectResponse.status);
      push(s.network, {
        id: params.requestId,
        loader: params.loaderId,
        method: params.request.method,
        url: String(params.request.url).slice(0, MAX_LINE),
        type: params.type ?? "Other",
        status: "pending",
      });
      break;
    }
    case "Network.responseReceived": {
      const r = request();
      if (r) r.status = String(params.response.status);
      break;
    }
    case "Network.loadingFailed": {
      const r = request();
      if (r) r.status = String(params.errorText);
      break;
    }
  }
}

/** Registered on first use, so importing this module needs no chrome API. */
function listen(): void {
  if (listening) return;
  listening = true;
  chrome.debugger.onEvent.addListener(onEvent as any);
  // The user closed the yellow bar, or the tab went away.
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined) held.delete(source.tabId);
  });
  chrome.tabs.onRemoved.addListener((tabId) => void held.delete(tabId));
}

export const isHeld = (tabId: number): boolean => held.has(tabId);

/** Runs fn with the debugger attached, detaching afterwards unless the tab has a held session. */
export async function withDebugger<T>(tabId: number, fn: (send: Send) => Promise<T>): Promise<T> {
  if (held.has(tabId)) {
    armIdle();
    return fn(sender(tabId));
  }
  await attach(tabId);
  try {
    return await fn(sender(tabId));
  } finally {
    await detach(tabId);
  }
}

/** Listens for one CDP event of a tab (attached by the caller): `get` waits at most `ms` for it. */
export function watchEvent<T = any>(tabId: number, method: string): { get: (ms: number) => Promise<T | undefined>; stop: () => void } {
  let found: T | undefined;
  let notify: ((v: T) => void) | undefined;
  const listener = (source: chrome.debugger.Debuggee, name: string, params: any) => {
    if (source.tabId !== tabId || name !== method) return;
    found = params as T;
    notify?.(found);
  };
  chrome.debugger.onEvent.addListener(listener as any);
  return {
    get: (ms) =>
      found !== undefined
        ? Promise.resolve(found)
        : new Promise((resolve) => {
            const timer = setTimeout(() => resolve(undefined), ms);
            notify = (v) => {
              clearTimeout(timer);
              resolve(v);
            };
          }),
    stop: () => chrome.debugger.onEvent.removeListener(listener as any),
  };
}

/** Keeps the debugger attached to the tab until releaseAll (or 5 idle minutes) and starts recording. */
export async function hold(tabId: number): Promise<Send> {
  listen();
  if (!held.has(tabId)) {
    await attach(tabId);
    held.set(tabId, { console: [], network: [] });
    try {
      // Enabling Runtime and Log replays what the page already logged; Network only reports from now on.
      for (const domain of ["Page", "Runtime", "Log", "Network"]) await sender(tabId)(`${domain}.enable`);
    } catch (e) {
      held.delete(tabId);
      await detach(tabId);
      throw e;
    }
  }
  armIdle();
  return sender(tabId);
}

/** The viewport emulated on a held tab, so that temporary resizes can restore it. */
export const viewportOf = (tabId: number): Viewport | undefined => held.get(tabId)?.viewport;

export function rememberViewport(tabId: number, viewport: Viewport | undefined): void {
  const s = held.get(tabId);
  if (s) s.viewport = viewport;
}

/** Answers the dialogs of a held tab from now on. */
export function answerDialogs(tabId: number, answer: DialogAnswer): void {
  const s = held.get(tabId);
  if (s) s.dialog = answer;
}

/** Detaches every held session; this also drops the emulated viewport. */
export async function releaseAll(): Promise<void> {
  const tabs = [...held.keys()];
  held.clear();
  armIdle();
  await Promise.all(tabs.map(detach));
}

export const consoleLines = (tabId: number): string[] => [...(held.get(tabId)?.console ?? [])];

export const networkLines = (tabId: number): string[] => (held.get(tabId)?.network ?? []).map((r) => `${r.method} ${r.status} ${r.type} ${r.url}`);
