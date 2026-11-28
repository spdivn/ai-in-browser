import { HOST_NAME } from "../../../shared/constants";
import type { HubToExt, ToolResult } from "../../../shared/protocol";
import { isHistoryStep, toolByName } from "../../../shared/tools";
import type { ConfirmChoice, PanelToSw, SwToPanel } from "../messages";
import { recordChat, renameChat, type ChatEntry } from "../chats";
import { IconAnimator, actionIconPainter, applyActionIcon } from "../icon";
import { resolveLang, setLang, t } from "../i18n";
import type { ThemeSettings } from "../sidepanel/theme";
import { appendActivity, type ActivityEntry } from "./activity-log";
import { Backoff } from "./backoff";
import { releaseAll } from "./debugger";
import { armIdle, hideOverlay, showOverlay } from "./overlay";
import { overlayView } from "./overlay-labels";
import { DEFAULT_PERMISSIONS, addToAllowlist, decide, describeAction, hostOf, isExcluded, type PermissionState } from "./permissions";
import { markUntrusted } from "./untrusted";
import { executeTool, getPageContext, resolveTarget, webUrl, type ToolTarget } from "./tool-executor";

const CONFIRM_TIMEOUT_MS = 60_000;
const HISTORY_LIMIT = 2000;

let hub: chrome.runtime.Port | undefined;
let lastStatus: HubToExt | undefined;
let lastModels: HubToExt | undefined;
let lastCommands: HubToExt | undefined;
let lastSession: Extract<HubToExt, { type: "session.info" }> | undefined;
let hostVersion: string | undefined;
let hostMismatch: Extract<SwToPanel, { type: "host.mismatch" }> | undefined;
let chatsChain: Promise<unknown> = Promise.resolve();
let lastDisconnect = "Host non ancora connesso.";
let history: SwToPanel[] = [];
let confirmSeq = 0;
let permState: PermissionState = DEFAULT_PERMISSIONS;
const panels = new Set<chrome.runtime.Port>();
const pending = new Map<string, { message: SwToPanel; resolve: (v: any) => void }>();
/** Tab-changing tools: their target legitimately differs from the confirmed page. */
const NO_PAGE_RECHECK = new Set(["browser_navigate", "browser_tab_new", "browser_tab_close", "browser_tab_select"]);
let execChain: Promise<unknown> = Promise.resolve();
const hubBackoff = new Backoff();
let hubRetryTimer: ReturnType<typeof setTimeout> | undefined;

const SELECTION_MENU = "ask-selection";
/** A selection sent from the context menu before any panel was connected to receive it. */
let pendingQuote: string | undefined;

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
const permReady = chrome.storage.local
  .get(["perm", "lang"])
  .then((r) => {
    setLang(resolveLang(r.lang));
    if (r.perm) permState = r.perm as PermissionState;
  })
  .catch(() => {});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.lang) {
    setLang(resolveLang(changes.lang.newValue));
    chrome.contextMenus?.update(SELECTION_MENU, { title: t("menu.askSelection") }, () => void chrome.runtime.lastError);
  }
  if (changes.perm?.newValue) permState = changes.perm.newValue as PermissionState;
  if (changes.theme) paintActionIcon(changes.theme.newValue as Partial<ThemeSettings> | undefined);
});

function paintActionIcon(theme: Partial<ThemeSettings> | undefined): void {
  iconPainter.theme(theme);
  applyActionIcon(theme).catch((e) => console.warn("setIcon non riuscito", e));
}

// While the panel's Copilot works, the toolbar robot looks around (unless a panel asked for reduced motion).
const iconPainter = actionIconPainter();
const iconAnimator = new IconAnimator((look) => iconPainter.show(look));
let reduceMotion = false;
// Chrome resets the icon to the manifest one on restart: repaint it every time the worker starts.
void chrome.storage.local
  .get("theme")
  .then((r) => paintActionIcon(r.theme as Partial<ThemeSettings> | undefined))
  .catch(() => {});

function broadcast(m: SwToPanel): void {
  for (const p of panels) p.postMessage(m);
}

function record(m: SwToPanel): void {
  history.push(m);
  if (history.length > HISTORY_LIMIT) history.shift();
  broadcast(m);
}

/** Edits the panel's chat list (serialized: get+set is not atomic). */
function updateChats(edit: (list: ChatEntry[], id: string) => ChatEntry[]): void {
  const id = lastSession?.sessionId;
  if (!id) return;
  chatsChain = chatsChain
    .then(async () => {
      const { chats } = await chrome.storage.local.get("chats");
      await chrome.storage.local.set({ chats: edit((chats as ChatEntry[] | undefined) ?? [], id) });
    })
    .catch(() => {});
}

function noteChat(prompt: string): void {
  const now = Date.now();
  updateChats((list, id) => recordChat(list, id, prompt, now));
}

function updateBadge(): void {
  chrome.action.setBadgeText({ text: pending.size ? String(pending.size) : "" }).catch(() => {});
}

function ask<T>(id: string, message: SwToPanel, timeoutMs: number, onTimeout: T): Promise<T> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (v: T) => {
      if (!pending.has(id)) return;
      clearTimeout(timer);
      pending.delete(id);
      chrome.notifications.clear(id).catch(() => {});
      broadcast({ type: "request.resolved", id });
      updateBadge();
      resolve(v);
    };
    if (timeoutMs) timer = setTimeout(() => finish(onTimeout), timeoutMs);
    pending.set(id, { message, resolve: finish });
    broadcast(message);
    updateBadge();
    if (panels.size === 0) {
      chrome.notifications.create(id, { type: "basic", iconUrl: "icon128.png", title: "Copilot in Browser", message: t("notification") }).catch(() => {});
    }
  });
}

/** Runs tool executions one at a time, in arrival order. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = execChain.then(fn, fn);
  execChain = run.catch(() => {});
  return run;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function pageChanged(name: string, target: ToolTarget): Promise<boolean> {
  if (NO_PAGE_RECHECK.has(name) || target.tabId === undefined) return false;
  const tab = await chrome.tabs.get(target.tabId).catch(() => undefined);
  return !tab || hostOf(tab.url) !== hostOf(target.url);
}

let logChain: Promise<unknown> = Promise.resolve();

/** Shows a tool step in the panels and, once finished, appends it to the activity log (without arguments: they may be private). */
function activity(name: string, status: "running" | ActivityEntry["status"], detail?: string, url?: string): void {
  record({ type: "tool.activity", name, status, detail });
  if (status === "running") return;
  const host = hostOf(url);
  const entry: ActivityEntry = { at: Date.now(), name, status, ...(host ? { host } : {}), ...(detail ? { detail: detail.slice(0, 300) } : {}) };
  logChain = logChain
    .then(async () => {
      const r = await chrome.storage.local.get("activityLog");
      await chrome.storage.local.set({ activityLog: appendActivity((r.activityLog as ActivityEntry[] | undefined) ?? [], entry) });
    })
    .catch(() => {});
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const spec = toolByName(name);
  if (!spec) return { ok: false, error: `Tool sconosciuto: ${name}` };
  if (name === "browser_tab_new" || (name === "browser_navigate" && !isHistoryStep(args.url))) {
    try {
      webUrl(args.url);
    } catch (e) {
      activity(name, "denied", errorText(e));
      return { ok: false, error: errorText(e) };
    }
  }
  let target: ToolTarget;
  try {
    target = await resolveTarget(name, args);
  } catch (e) {
    activity(name, "error", errorText(e));
    return { ok: false, error: errorText(e) };
  }
  const url = target.url;
  await permReady;
  const d = decide(permState, spec.kind, url, name);
  if (d.decision === "deny") {
    activity(name, "denied", d.reason, url);
    return { ok: false, error: d.reason };
  }
  let confirmed = false;
  if (d.decision === "ask") {
    const id = `c${++confirmSeq}`;
    const choice = await ask<ConfirmChoice>(
      id,
      { type: "confirm", id, description: describeAction(name, args, url), canAlwaysAllow: d.canAlwaysAllow },
      CONFIRM_TIMEOUT_MS,
      "deny",
    );
    if (choice === "deny") {
      activity(name, "denied", "Negato dall'utente", url);
      return { ok: false, error: "L'utente ha negato l'azione." };
    }
    const host = hostOf(url);
    if (choice === "always" && host) {
      permState = addToAllowlist(permState, host);
      await chrome.storage.local.set({ perm: permState });
    }
    confirmed = true;
  }
  return serialized(async () => {
    // Re-check every action: an earlier queued call may have navigated the tab off the approved host.
    if (spec.kind !== "read" && (await pageChanged(name, target))) {
      const error = confirmed
        ? "La pagina è cambiata dopo la conferma; ripeti browser_read_page."
        : "La pagina è cambiata prima dell'esecuzione; ripeti browser_read_page.";
      activity(name, "error", error, url);
      return { ok: false, error };
    }
    activity(name, "running");
    const view = overlayView(name, args);
    if (view && target.tabId !== undefined) await showOverlay(target.tabId, view);
    const result = markUntrusted(name, await executeTool(name, args, target.tabId, (u) => isExcluded(permState, u)));
    armIdle();
    activity(name, result.ok ? "done" : "error", result.ok ? undefined : result.error, url);
    return result;
  });
}

async function onHubMessage(msg: HubToExt): Promise<void> {
  switch (msg.type) {
    case "tool.call": {
      const result = await handleToolCall(msg.name, msg.args);
      hub?.postMessage({ type: "tool.result", callId: msg.callId, result });
      break;
    }
    case "permission.request": {
      const id = `p${msg.requestId}`;
      const optionId = await ask<string | null>(id, { type: "permission", id, requestId: msg.requestId, title: msg.title, options: msg.options }, 0, null);
      hub?.postMessage({ type: "permission.reply", requestId: msg.requestId, optionId });
      break;
    }
    case "permission.cancelled":
      // copilot withdrew the request (cancel/exit): drop the card; the hub ignores the resulting reply.
      pending.get(`p${msg.requestId}`)?.resolve(null);
      break;
    case "host.info":
      hostVersion = msg.version;
      break;
    case "status":
      if (msg.copilot !== "ready") iconAnimator.stop();
      if (msg.copilot === "idle") checkHostVersion();
      if (msg.copilot !== "ready") void hideOverlay();
      lastStatus = msg;
      broadcast({ type: "hub", msg });
      break;
    case "session.info":
      lastSession = msg;
      broadcast({ type: "hub", msg });
      break;
    case "commands":
      lastCommands = msg;
      broadcast({ type: "hub", msg });
      break;
    case "models":
      lastModels = msg;
      broadcast({ type: "hub", msg });
      break;
    case "prompt.done":
    case "prompt.error":
      iconAnimator.stop();
      void hideOverlay();
      // Queued, so that a running tool call (e.g. from the terminal) is not detached halfway.
      void serialized(releaseAll);
      record({ type: "hub", msg });
      break;
    default:
      record({ type: "hub", msg });
  }
}

/** A new hub said hello: warn when it was installed from another version of the extension. */
function checkHostVersion(): void {
  const ext = chrome.runtime.getManifest().version;
  hostMismatch = hostVersion === ext ? undefined : { type: "host.mismatch", host: hostVersion ?? null, ext };
  if (hostMismatch) broadcast(hostMismatch);
}

function connectHub(): void {
  if (hub) return;
  clearTimeout(hubRetryTimer);
  hubRetryTimer = undefined;
  const port = chrome.runtime.connectNative(HOST_NAME);
  hub = port;
  hubBackoff.connected(Date.now());
  port.onMessage.addListener((msg: HubToExt) => void onHubMessage(msg));
  port.onDisconnect.addListener(() => {
    lastDisconnect = chrome.runtime.lastError?.message ?? "Host terminato.";
    hub = undefined;
    iconAnimator.stop();
    lastStatus = undefined;
    lastModels = undefined;
    lastCommands = undefined;
    lastSession = undefined;
    hostVersion = undefined;
    hostMismatch = undefined;
    void hideOverlay();
    void serialized(releaseAll);
    // Nobody can receive the answers any more: deny pending confirmations, drop permission cards.
    for (const [id, entry] of [...pending]) entry.resolve(id.startsWith("c") ? "deny" : null);
    // Keep trying, also with no panel open: terminal tools need the hub too.
    hubBackoff.disconnected(Date.now());
    const retryMs = hubBackoff.next();
    hubRetryTimer = setTimeout(connectHub, retryMs);
    broadcast({ type: "hub.disconnected", message: lastDisconnect, retryMs });
  });
}

/** A user is waiting (panel opened, "Riprova ora"): do not wait for the scheduled retry. */
function connectHubNow(): void {
  if (hub) return;
  hubBackoff.reset();
  connectHub();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "sidepanel") return;
  panels.add(port);
  connectHubNow();
  if (hostMismatch) port.postMessage(hostMismatch);
  // The chat id goes first: a panel opened after a crash needs it to resume that chat.
  if (lastSession) port.postMessage({ type: "hub", msg: lastSession } satisfies SwToPanel);
  if (lastStatus) port.postMessage({ type: "hub", msg: lastStatus } satisfies SwToPanel);
  if (lastModels) port.postMessage({ type: "hub", msg: lastModels } satisfies SwToPanel);
  if (lastCommands) port.postMessage({ type: "hub", msg: lastCommands } satisfies SwToPanel);
  for (const m of history) port.postMessage(m);
  for (const e of pending.values()) port.postMessage(e.message);
  if (pendingQuote) {
    port.postMessage({ type: "composer.insert", text: pendingQuote } satisfies SwToPanel);
    pendingQuote = undefined;
  }
  port.onDisconnect.addListener(() => panels.delete(port));
  port.onMessage.addListener((m: PanelToSw) => void onPanelMessage(port, m));
});

async function onPanelMessage(port: chrome.runtime.Port, m: PanelToSw): Promise<void> {
  switch (m.type) {
    case "hub":
      if (!hub) {
        port.postMessage({ type: "hub.disconnected", message: lastDisconnect } satisfies SwToPanel);
        return;
      }
      if (m.msg.type === "session.start") {
        // another panel already started a session: ignore the duplicate.
        if (lastStatus?.type === "status" && lastStatus.copilot === "starting") return;
        history = [];
      }
      if (m.msg.type === "prompt") {
        const first = m.msg.blocks[0];
        const text = first?.type === "text" ? first.text : "";
        const images = m.msg.blocks.flatMap((b) => (b.type === "image" ? [{ mimeType: b.mimeType, data: b.data }] : []));
        record({ type: "user.prompt", text, ...(images.length ? { images } : {}) });
        noteChat(text || t("image.chat"));
        if (!reduceMotion) iconAnimator.start();
      }
      hub.postMessage(m.msg);
      break;
    case "confirm.reply":
      pending.get(m.id)?.resolve(m.choice);
      break;
    case "permission.reply":
      pending.get(m.id)?.resolve(m.optionId);
      break;
    case "hub.retry":
      connectHubNow();
      break;
    case "motion":
      reduceMotion = m.reduce;
      if (reduceMotion) iconAnimator.stop();
      break;
    case "chat.title":
      updateChats((list, id) => renameChat(list, id, m.title));
      break;
    case "page.context":
      try {
        port.postMessage({ type: "page.context.result", context: await getPageContext() } satisfies SwToPanel);
      } catch (e) {
        port.postMessage({ type: "page.context.result", error: e instanceof Error ? e.message : String(e) } satisfies SwToPanel);
      }
      break;
  }
}

chrome.notifications.onClicked.addListener((id) => void chrome.notifications.clear(id));

// Keep the hub (and thus terminal MCP access) alive while Chrome runs.
chrome.runtime.onStartup.addListener(connectHub);
chrome.runtime.onInstalled.addListener(() => {
  connectHub();
  void permReady.then(() =>
    chrome.contextMenus.create({ id: SELECTION_MENU, title: t("menu.askSelection"), contexts: ["selection"] }, () => void chrome.runtime.lastError),
  );
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== SELECTION_MENU || !info.selectionText) return;
  // open() must run within the click's user gesture, before any await.
  if (tab?.windowId !== undefined) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  if (panels.size > 0) broadcast({ type: "composer.insert", text: info.selectionText });
  else pendingQuote = info.selectionText;
});
connectHub();
