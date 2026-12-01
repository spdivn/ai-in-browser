import { t } from "../i18n";
/** The only user of chrome.debugger: one-off sessions, plus held ones for viewport emulation, console and network. */

const IDLE_MS = 5 * 60_000;
const MAX_ENTRIES = 500;
const MAX_LINE = 1000;

export interface Viewport {
  width: number;
  height: number;
  mobile: boolean;
}

export interface NetworkEntry {
  /** Number shown to the model, to ask for the details. */
  n: number;
  id: string;
  loader: string;
  method: string;
  url: string;
  type: string;
  status: string;
  requestHeaders?: Record<string, unknown>;
  postData?: string;
  responseHeaders?: Record<string, unknown>;
  mimeType?: string;
  startedAt?: number;
  /** Seconds since the epoch. */
  wallTime?: number;
  ms?: number;
}

/** A request answered (or blocked) by us instead of the network. */
export interface MockRule {
  pattern: string;
  block: boolean;
  status: number;
  body: string;
  contentType: string;
}

interface Session {
  mocks: MockRule[];
  /** Origin of the current page: logs survive reloads and navigations within it. */
  origin?: string;
  seq: number;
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

/** A one-off attachment kept open for a while, shared by concurrent calls. */
interface Linger {
  ready: Promise<void>;
  users: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** How long a one-off attachment stays open after its last use. */
const LINGER_MS = 60_000;

const held = new Map<number, Session>();
const lingering = new Map<number, Linger>();
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let listening = false;

/** A function that sends DevTools protocol commands to one tab. */
const sender =
  (tabId: number): Send =>
  async (method, params) =>
    (await chrome.debugger.sendCommand({ tabId }, method, params)) as any;

/** Attaches the debugger, with a readable error when it cannot. */
async function attach(tabId: number): Promise<void> {
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(t("bg.debuggerAttach", { msg }), { cause: e });
  }
}

/** Detaches the debugger, ignoring a tab that is already gone. */
const detach = (tabId: number) => chrome.debugger.detach({ tabId }).catch(() => {});

/** Restarts the countdown that releases every tab after a while without use. */
function armIdle(): void {
  clearTimeout(idleTimer);
  idleTimer = held.size ? setTimeout(() => void releaseAll(), IDLE_MS) : undefined;
}

/** Appends to a log, dropping the oldest entry when it is full. */
function push<T>(list: T[], item: T): void {
  list.push(item);
  if (list.length > MAX_ENTRIES) list.shift();
}

/** The text of one console argument. */
const argText = (a: any): string =>
  a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : String(a.description ?? a.type);

/** The origin of an address, or undefined when it is not one. */
const originOf = (url: unknown): string | undefined => {
  try {
    return new URL(String(url)).origin;
  } catch {
    return undefined;
  }
};

/** CDP url patterns: `*` and `?` are wildcards. */
const matches = (pattern: string, url: string): boolean =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
  ).test(url);

/** Encodes text as UTF-8 base64. */
const base64 = (s: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/** Answers an intercepted request: from the matching mock rule, or from the network. */
function answerPaused(tabId: number, s: Session, params: any): void {
  const rule = s.mocks.find((m) => matches(m.pattern, String(params.request.url)));
  const send = sender(tabId);
  const { requestId } = params;
  const done = !rule
    ? send("Fetch.continueRequest", { requestId })
    : rule.block
      ? send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
      : send("Fetch.fulfillRequest", {
          requestId,
          responseCode: rule.status,
          responseHeaders: [
            { name: "Content-Type", value: rule.contentType },
            { name: "Access-Control-Allow-Origin", value: "*" },
          ],
          body: base64(rule.body),
        });
  void done.catch(() => {});
}

/** Records what a held tab reports: console messages, requests, dialogs and navigations. */
function onEvent(source: chrome.debugger.Debuggee, method: string, params: any): void {
  const s = source.tabId === undefined ? undefined : held.get(source.tabId);
  if (!s) return;
  /** Adds a line to the tab's console log. */
  const log = (line: string) => push(s.console, line.slice(0, MAX_LINE));
  /** The latest recorded request with the id of this event. */
  const request = () => [...s.network].reverse().find((r) => r.id === params.requestId);
  switch (method) {
    case "Page.javascriptDialogOpening": {
      const answer = s.dialog;
      const outcome = t(!answer ? "bg.log.noAnswer" : answer.accept ? "bg.log.accepted" : "bg.log.dismissed");
      log(`[dialog] ${params.type}: ${params.message} → ${outcome}`);
      if (answer) void sender(source.tabId!)("Page.handleJavaScriptDialog", { ...answer }).catch(() => {});
      break;
    }
    case "Page.frameNavigated":
      // New document in the main frame: drop the old page's entries. Its own requests are already in, under its loaderId.
      if (!params.frame.parentId) {
        const origin = originOf(params.frame.url);
        // Another origin (maybe an excluded one before or after): nothing is carried over.
        if (!origin || origin !== s.origin) {
          s.console.length = 0;
          s.network = s.network.filter((r) => r.loader === params.frame.loaderId);
        } else {
          log(t("bg.log.navigation", { url: params.frame.url }));
        }
        s.origin = origin;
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
        n: ++s.seq,
        requestHeaders: params.request.headers,
        postData: params.request.postData,
        startedAt: params.timestamp,
        wallTime: params.wallTime,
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
      if (r) {
        r.status = String(params.response.status);
        r.responseHeaders = params.response.headers;
        r.mimeType = params.response.mimeType;
      }
      break;
    }
    case "Network.loadingFinished": {
      const r = request();
      if (r?.startedAt !== undefined) r.ms = Math.round((params.timestamp - r.startedAt) * 1000);
      break;
    }
    case "Fetch.requestPaused":
      answerPaused(source.tabId!, s, params);
      break;
    case "Network.loadingFailed": {
      const r = request();
      if (r) r.status = String(params.errorText);
      break;
    }
  }
}

/** Drops what we know about a tab whose debugger is gone. */
function forget(tabId: number): void {
  held.delete(tabId);
  clearTimeout(lingering.get(tabId)?.timer);
  lingering.delete(tabId);
}

/** Registered on first use, so importing this module needs no chrome API. */
function listen(): void {
  if (listening) return;
  listening = true;
  chrome.debugger.onEvent.addListener(onEvent as any);
  // The user closed the yellow bar, or the tab went away.
  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId !== undefined) forget(source.tabId);
  });
  chrome.tabs.onRemoved.addListener(forget);
}

/** Whether the debugger is staying attached to the tab. */
export const isHeld = (tabId: number): boolean => held.has(tabId);

/** Detaches a one-off attachment once it has gone unused for LINGER_MS. */
function armLinger(tabId: number, l: Linger): void {
  clearTimeout(l.timer);
  l.timer = setTimeout(() => {
    if (lingering.get(tabId) !== l || l.users) return;
    lingering.delete(tabId);
    void detach(tabId);
  }, LINGER_MS);
}

/**
 * Runs fn with the debugger attached. Outside a held session the attachment lingers for LINGER_MS,
 * so that consecutive calls do not make Chrome's debugging bar appear and disappear (moving the page).
 */
export async function withDebugger<T>(tabId: number, fn: (send: Send) => Promise<T>): Promise<T> {
  if (held.has(tabId)) {
    armIdle();
    return fn(sender(tabId));
  }
  listen();
  let l = lingering.get(tabId);
  if (!l) {
    l = { ready: attach(tabId), users: 0 };
    lingering.set(tabId, l);
  }
  l.users++;
  clearTimeout(l.timer);
  try {
    await l.ready;
  } catch (e) {
    l.users--;
    if (lingering.get(tabId) === l) lingering.delete(tabId);
    throw e;
  }
  try {
    return await fn(sender(tabId));
  } finally {
    l.users--;
    if (lingering.get(tabId) === l && !l.users) armLinger(tabId, l);
  }
}

/** Listens for one CDP event of a tab (attached by the caller): `get` waits at most `ms` for it. */
export function watchEvent<T = any>(tabId: number, method: string): { get: (ms: number) => Promise<T | undefined>; stop: () => void } {
  let found: T | undefined;
  let notify: ((v: T) => void) | undefined;
  /** Keeps the first matching event until someone asks for it. */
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
    const l = lingering.get(tabId);
    if (l) {
      // A one-off attachment is still open: adopt it, a second attach would fail.
      lingering.delete(tabId);
      clearTimeout(l.timer);
      await l.ready;
    } else {
      await attach(tabId);
    }
    if (held.has(tabId)) {
      armIdle();
      return sender(tabId);
    }
    const tab = await chrome.tabs.get?.(tabId)?.catch(() => undefined);
    held.set(tabId, { console: [], network: [], mocks: [], seq: 0, origin: originOf(tab?.url) });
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

/** Stores the viewport now emulated on a held tab. */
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
  const tabs = [...held.keys(), ...[...lingering].filter(([, l]) => !l.users).map(([id]) => id)];
  for (const id of tabs) forget(id);
  held.clear();
  armIdle();
  await Promise.all(tabs.map(detach));
}

/** The console messages recorded on a tab. */
export const consoleLines = (tabId: number): string[] => [...(held.get(tabId)?.console ?? [])];

/** One line per recorded request, optionally only the failed ones. */
export const networkLines = (tabId: number, failedOnly = false): string[] =>
  (held.get(tabId)?.network ?? [])
    .filter((r) => !failedOnly || !/^(pending|[123]\d\d)$/.test(r.status))
    .map((r) => `#${r.n} ${r.method} ${r.status} ${r.type} ${r.url}`);

/** The recorded requests with all their details. */
export const networkEntries = (tabId: number): readonly NetworkEntry[] => [...(held.get(tabId)?.network ?? [])];

/** The recorded request with the number shown to the model. */
export const requestOf = (tabId: number, n: number): Readonly<NetworkEntry> | undefined => held.get(tabId)?.network.find((r) => r.n === n);

/** Replaces the tab's mock rules; none turns interception off. */
export async function setMocks(tabId: number, rules: MockRule[]): Promise<void> {
  const send = await hold(tabId);
  const s = held.get(tabId)!;
  s.mocks = rules;
  if (rules.length) await send("Fetch.enable", { patterns: rules.map((r) => ({ urlPattern: r.pattern })) });
  else await send("Fetch.disable");
}

/** The mock rules active on a tab. */
export const mocksOf = (tabId: number): MockRule[] => [...(held.get(tabId)?.mocks ?? [])];
