import type { QuestionAnswer } from "../../../shared/questions";
import { HOST_NAME, PRODUCT_NAME } from "../../../shared/constants";
import type { ExtToHub, HubToExt, ToolResult } from "../../../shared/protocol";
import { isHistoryStep, toolByName, type ToolKind } from "../../../shared/tools";
import type {
  ConfirmChoice,
  PageErrorMessage,
  PanelToSw,
  PickedFile,
  RecordedMessage,
  FrameLoadedMessage,
  Selection,
  SelectionMessage,
  StepTarget,
  StopMessage,
  SwToPanel,
} from "../messages";
import { recordChat, renameChat, type ChatEntry } from "../chats";
import { IconAnimator, actionIconPainter, applyActionIcon } from "../icon";
import { getLang, resolveLang, setLang, t, type Key } from "../i18n";
import type { ThemeSettings } from "../sidepanel/theme";
import { appendActivity, type ActivityEntry } from "./activity-log";
import { Backoff } from "./backoff";
import { hold, networkEntries, releaseAll, withDebugger } from "./debugger";
import { textBodies, toHar } from "./har";
import { needsRecording, runChecks, screenshotOf, startUrl } from "../sidepanel/qa-suite";
import { clearErrors, pageError, showErrors, syncErrorWatch } from "./error-badge";
import { isRepeatable, locate, testFile, testLines } from "./recording";
import { highlight, hintsOf, previewOf } from "./page-extras";
import { markDownloadsStart } from "./downloads";
import { bugReport } from "./bug-report";
import { addLine, pageLoaded, recordingTab, startRecording, stopRecording } from "./user-recording";
import { frameLocation } from "./frames";
import { appendHistory } from "./history";
import { joinGroup } from "./tab-group";
import { lookUpTargets } from "./targets";
import { armIdle, hideOverlay, showOverlay, waitingOverlay } from "./overlay";
import { overlayView } from "./overlay-labels";
import {
  DEFAULT_PERMISSIONS,
  excludedReason,
  protectedReason,
  addToAllowlist,
  decide,
  describeAction,
  hostOf,
  isBlockedUrl,
  isExcluded,
  type PermissionState,
} from "./permissions";
import { markUntrusted } from "./untrusted";
import { redactText } from "./redact";
import {
  executeTool,
  forgetTargets,
  getPageContext,
  pickOnActiveTab,
  resolveTarget,
  selectedText,
  unpinTarget,
  webUrl,
  type ToolTarget,
} from "./tool-executor";

const CONFIRM_TIMEOUT_MS = 60_000;
/** Shorter than the 120 s a terminal call waits. */
const FILE_TIMEOUT_MS = 100_000;
const HISTORY_LIMIT = 2000;

let hub: chrome.runtime.Port | undefined;
let lastStatus: HubToExt | undefined;
let lastModels: HubToExt | undefined;
let lastEffort: HubToExt | undefined;
let lastAgentMode: HubToExt | undefined;
let lastUsage: HubToExt | undefined;
let lastTokens: HubToExt | undefined;
let lastCommands: HubToExt | undefined;
let lastSession: Extract<HubToExt, { type: "session.info" }> | undefined;
let hostVersion: string | undefined;
let hostMismatch: Extract<SwToPanel, { type: "host.mismatch" }> | undefined;
let chatsChain: Promise<unknown> = Promise.resolve();
let lastDisconnect: string | undefined;
let history: SwToPanel[] = [];
/** The browser steps of the current chat, as Playwright lines. Kept in memory only: they hold typed text. */
let recorded: string[] = [];
let recordedStart: string | undefined;
const MAX_RECORDED = 500;
let confirmSeq = 0;
let permState: PermissionState = DEFAULT_PERMISSIONS;
/** A panel prompt is being answered: only then can an approval last "for this answer". */
let answering = false;
/** Hosts approved until the current answer ends. */
const turnHosts = new Set<string>();
const panels = new Set<chrome.runtime.Port>();
const pending = new Map<string, { message: SwToPanel; resolve: (v: any) => void }>();
/** Tab-changing tools: their target legitimately differs from the confirmed page. */
const NO_PAGE_RECHECK = new Set(["browser_navigate", "browser_tab_new", "browser_tab_close", "browser_tab_select"]);
let execChain: Promise<unknown> = Promise.resolve();
const hubBackoff = new Backoff();
let hubRetryTimer: ReturnType<typeof setTimeout> | undefined;

const SELECTION_MENU = "ask-selection";
/** What a context menu action sent before any panel was connected to receive it. */
let pendingFromMenu: SwToPanel | undefined;
const MENUS = [
  { id: SELECTION_MENU, title: "menu.askSelection", contexts: ["selection"] },
  { id: "explain-selection", title: "menu.explain", contexts: ["selection"] },
  { id: "translate-selection", title: "menu.translate", contexts: ["selection"] },
  { id: "summarize-page", title: "menu.summarize", contexts: ["page"] },
  { id: "ask-link", title: "menu.askLink", contexts: ["link"] },
] as const;

/** The user allowed browser_evaluate (setting "scripts", off by default). */
let scriptsOn = false;
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
const permReady = chrome.storage.local
  .get(["perm", "lang", "errorBadge", "scripts"])
  .then((r) => {
    scriptsOn = r.scripts === true;
    void syncErrorWatch(r.errorBadge === true).catch((e) => console.warn("errorBadge", e));
    setLang(resolveLang(r.lang));
    if (r.perm) permState = r.perm as PermissionState;
  })
  .catch(() => {});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.lang) {
    setLang(resolveLang(changes.lang.newValue));
    hub?.postMessage({ type: "lang", value: getLang() } satisfies ExtToHub);
    for (const m of MENUS) chrome.contextMenus?.update(m.id, { title: t(m.title) }, () => void chrome.runtime.lastError);
  }
  if (changes.perm?.newValue) {
    const next = changes.perm.newValue as PermissionState;
    // A mode change takes back what was granted for the answer.
    if (next.mode !== permState.mode) turnHosts.clear();
    permState = next;
  }
  if (changes.scripts) scriptsOn = changes.scripts.newValue === true;
  if (changes.errorBadge) void syncErrorWatch(changes.errorBadge.newValue === true).catch((e) => console.warn("errorBadge", e));
  if (changes.theme) paintActionIcon(changes.theme.newValue as Partial<ThemeSettings> | undefined);
});

/** Draws the toolbar icon with the theme's colors. */
function paintActionIcon(theme: Partial<ThemeSettings> | undefined): void {
  iconPainter.theme(theme);
  applyActionIcon(theme).catch((e) => console.warn("setIcon failed", e));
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

/** Sends a message to every open side panel. */
function broadcast(m: SwToPanel): void {
  for (const p of panels) p.postMessage(m);
}

/** Broadcasts a message and keeps it, so that a panel opened later sees it too. */
function record(m: SwToPanel): void {
  appendHistory(history, m, HISTORY_LIMIT);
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

/** Adds the current chat to the recent chats, titled after its first prompt. */
function noteChat(prompt: string): void {
  const now = Date.now();
  updateChats((list, id) => recordChat(list, id, prompt, now));
}

/** Shows on the icon how many requests wait for the user. */
function updateBadge(): void {
  // The count means "your turn": the same amber as the panel.
  if (pending.size) chrome.action.setBadgeBackgroundColor?.({ color: "#b25c00" })?.catch(() => {});
  chrome.action.setBadgeText({ text: pending.size ? String(pending.size) : "" }).catch(() => {});
  showErrors(!pending.size);
}

/** Shows a card in the panel and resolves with the user's reply, or with `onTimeout`. */
function ask<T>(id: string, message: SwToPanel, timeoutMs: number, onTimeout: T): Promise<T> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Settles the card once, removing it from the panels. */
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
    // The pill on the page must not keep naming the previous action while Copilot waits.
    void waitingOverlay();
    if (panels.size === 0) {
      chrome.notifications.create(id, { type: "basic", iconUrl: "icon128.png", title: PRODUCT_NAME, message: t("notification") }).catch(() => {});
    }
  });
}

/** Marks that no answer is running and forgets the permissions granted for it. */
function endAnswer(): void {
  unpinTarget("panel");
  answering = false;
  turnHosts.clear();
}

/** Calls from the terminal cannot be cancelled: they are refused for a while instead. */
const STOP_MS = 10_000;
let stoppedUntil = 0;
/** Bumped by every stop: calls already waiting to run are dropped. */
let stopCount = 0;
let stopReason: Key = "bg.stopped";

/** Denies pending confirmations and drops the calls waiting to run: nothing asked before a stop may still happen. */
function dropWaiting(reason: Key): void {
  stopCount++;
  stopReason = reason;
  turnHosts.clear();
  for (const [id, entry] of [...pending]) if (id.startsWith("c")) entry.resolve("deny");
}

/** The "Stop" button of the in-page overlay. */
function stopAll(): void {
  stoppedUntil = Date.now() + STOP_MS;
  dropWaiting("bg.stopped");
  if (answering) hub?.postMessage({ type: "cancel" });
  for (const entry of [...pending.values()]) entry.resolve(null);
  void hideOverlay();
  record({ type: "notice", text: t("stopped") });
}

/** Runs tool executions one at a time, in arrival order. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = execChain.then(fn, fn);
  execChain = run.catch(() => {});
  return run;
}

/** The message of an Error, or the thrown value as a string. */
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Whether the tab moved to another site since the call was authorized. */
async function pageChanged(name: string, target: ToolTarget): Promise<boolean> {
  if (NO_PAGE_RECHECK.has(name) || target.tabId === undefined) return false;
  const tab = await chrome.tabs.get(target.tabId).catch(() => undefined);
  if (!tab) return true;
  if (!target.frameId) return hostOf(tab.url) !== hostOf(target.url);
  const frame = await frameLocation(target.tabId, target.frameId, tab.url).catch(() => undefined);
  return !frame || hostOf(tab.url) !== hostOf(target.pageUrl) || hostOf(frame) !== hostOf(target.url);
}

/** Why the tab, as it is now, must not be touched: excluded sites for every call, protected pages for reads. */
async function offLimits(kind: ToolKind, tabId: number | undefined): Promise<string | undefined> {
  if (tabId === undefined) return undefined;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  for (const url of [tab?.url, tab?.pendingUrl]) {
    if (isExcluded(permState, url)) return excludedReason();
    if (kind === "read" && isBlockedUrl(url)) return protectedReason();
  }
  return undefined;
}

let logChain: Promise<unknown> = Promise.resolve();

/** What a step did, for the chat: never the typed text. */
function stepText(name: string, args: Record<string, unknown>, element: string | undefined, url: string | undefined): string {
  // Tools without an overlay (tabs, screenshots) have their own wording.
  const label = overlayView(name, args)?.label ?? t(`step.${name}` as Key);
  return [label, element ? `«${element}»` : "", hostOf(url) ? `· ${hostOf(url)}` : ""].filter(Boolean).join(" ");
}

/** Shows a tool step in the panels and, once finished, appends it to the activity log (without arguments: they may be private). */
function activity(name: string, status: "running" | ActivityEntry["status"], detail?: string, url?: string, step?: string, target?: StepTarget): void {
  const done = status === "running" ? {} : { step: step ?? stepText(name, {}, undefined, url), ...(target ? { target } : {}) };
  record({ type: "tool.activity", name, status, detail, ...done });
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

/** The single path of every tool call: validate, check permissions, ask the user if needed, run it and log the outcome. */
async function handleToolCall(name: string, args: Record<string, unknown>, fromPanel = false, session = "panel"): Promise<ToolResult> {
  const spec = toolByName(name);
  if (!spec) return { ok: false, error: t("bg.unknownTool", { name }) };
  const stopsBefore = stopCount;
  if (Date.now() < stoppedUntil) {
    activity(name, "denied", t("bg.stopped"));
    return { ok: false, error: t("bg.stopped") };
  }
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
    target = await resolveTarget(name, args, session);
  } catch (e) {
    activity(name, "error", errorText(e));
    return { ok: false, error: errorText(e) };
  }
  const url = target.url;
  await permReady;
  // Inside an iframe the page around it must be allowed too.
  // An excluded page cannot be navigated away from either: that is acting on it.
  const onPage = target.frameId
    ? decide(permState, "read", target.pageUrl)
    : isExcluded(permState, target.pageUrl)
      ? ({ decision: "deny", reason: excludedReason() } as const)
      : undefined;
  const d = onPage?.decision === "deny" ? onPage : decide(permState, spec.kind, url, name, scriptsOn);
  if (d.decision === "deny") {
    activity(name, "denied", d.reason, url);
    return { ok: false, error: d.reason };
  }
  let confirmed = false;
  const host = hostOf(url);
  // Scripts are confirmed one by one: the user must read each of them.
  const grantable = name !== "browser_evaluate" && !!host;
  // Choosing the file is the confirmation, in every mode: no setting lets Copilot take one by itself.
  const needsFile = name === "browser_request_file";
  if (needsFile) {
    const id = `c${++confirmSeq}`;
    const targets = await lookUpTargets(target.tabId, args, true);
    const answer = await ask<PickedFile | "deny" | null>(
      id,
      { type: "file.request", id, description: describeAction(name, targets.args, url) },
      FILE_TIMEOUT_MS,
      null,
    );
    await targets.clear();
    if (!answer || answer === "deny" || stopCount !== stopsBefore) {
      activity(name, "denied", t("bg.noFileChosen"), url);
      return { ok: false, error: t("bg.userNoFile") };
    }
    args = { ...args, file: answer };
    confirmed = true;
  }
  if (!needsFile && d.decision === "ask" && !(grantable && turnHosts.has(host))) {
    const id = `c${++confirmSeq}`;
    const canAllowTurn = grantable && answering;
    // The user sees on the page what they are approving, named as the page names it.
    const targets = await lookUpTargets(target.tabId, args, true);
    if (stopCount !== stopsBefore) {
      await targets.clear();
      activity(name, "denied", t(stopReason), url);
      return { ok: false, error: t(stopReason) };
    }
    const first = Array.isArray(args.fields) ? (args.fields[0] as { ref?: unknown } | undefined)?.ref : undefined;
    const preview = await previewOf(target.tabId, args.ref ?? first);
    if (stopCount !== stopsBefore) {
      await targets.clear();
      activity(name, "denied", t(stopReason), url);
      return { ok: false, error: t(stopReason) };
    }
    const choice = await ask<ConfirmChoice>(
      id,
      {
        type: "confirm",
        id,
        description: describeAction(name, targets.args, url),
        canAlwaysAllow: d.canAlwaysAllow,
        canAllowTurn,
        ...(preview ? { preview } : {}),
        expiresAt: Date.now() + CONFIRM_TIMEOUT_MS,
      },
      CONFIRM_TIMEOUT_MS,
      "deny",
    );
    await targets.clear();
    if (choice === "deny") {
      activity(name, "denied", t("bg.deniedByUser"), url);
      return { ok: false, error: t("bg.userDenied") };
    }
    if (choice === "turn" && canAllowTurn && answering) turnHosts.add(host);
    if (choice === "always" && host) {
      permState = addToAllowlist(permState, host);
      await chrome.storage.local.set({ perm: permState });
    }
    confirmed = true;
  }
  return serialized(async () => {
    if (stopCount !== stopsBefore) {
      activity(name, "denied", t(stopReason), url);
      return { ok: false, error: t(stopReason) };
    }
    // The tab may have moved while this call waited: reads are not re-checked below.
    const refused = await offLimits(spec.kind, target.tabId);
    if (refused) {
      activity(name, "denied", refused, url);
      return { ok: false, error: refused };
    }
    // Re-check every action: an earlier queued call may have navigated the tab off the approved host.
    if (spec.kind !== "read" && (await pageChanged(name, target))) {
      const error = confirmed ? t("bg.changedAfterConfirm") : t("bg.changedBeforeRun");
      activity(name, "error", error, url);
      return { ok: false, error };
    }
    activity(name, "running");
    // The tab Copilot is about to use (a new one joins when it is created).
    if (name !== "browser_tab_close") await joinGroup(target.tabId);
    const view = overlayView(name, args);
    const located = isRepeatable(name) ? await locate(target.tabId, args) : undefined;
    // Looked up before acting: a click may remove the element.
    const { name: element } = await lookUpTargets(target.tabId, args, false);
    if (view && target.tabId !== undefined) await showOverlay(target.tabId, view);
    const result = markUntrusted(name, await executeTool(name, args, target.tabId, (u) => isExcluded(permState, u), session));
    armIdle();
    // The chat's steps are those of its own copilot, not of a terminal using the browser meanwhile.
    if (fromPanel && located && result.ok && recorded.length < MAX_RECORDED) {
      if (recorded.length === 0) recordedStart = name === "browser_navigate" || name === "browser_tab_new" ? undefined : url;
      recorded.push(...testLines(name, args, located));
    }
    const ref = typeof args.ref === "string" ? args.ref : undefined;
    const shown = ref && target.tabId !== undefined ? { tabId: target.tabId, ref } : undefined;
    // Assertion and wait errors quote the arguments: they stay out of the activity log.
    const quoting = name === "browser_assert" ? t("bg.assertFailed") : name === "browser_wait_for" ? t("bg.conditionUnmet") : undefined;
    const detail = result.ok ? undefined : (quoting ?? result.error);
    activity(name, result.ok ? "done" : "error", detail, url, stepText(name, args, element, url), shown);
    return result;
  });
}

/** Reads the active tab for a bug report the user asked for: same exclusions and redaction as the tools. */
async function collectBug(withScreenshot: boolean): Promise<string> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error(t("bg.noActiveTab"));
  if (isExcluded(permState, tab.url)) throw new Error(excludedReason());
  if (isBlockedUrl(tab.url)) throw new Error(protectedReason());
  const id = tab.id;
  /** Whether the user excluded the site of an address. */
  const excluded = (u?: string) => isExcluded(permState, u);
  /** The lines a console or network tool returns, or none when it has nothing. */
  const lines = async (name: string, empty: string): Promise<string[]> => {
    const r = await executeTool(name, {}, id, excluded);
    const first = r.ok && r.content[0]?.type === "text" ? r.content[0].text : "";
    return first && !first.startsWith(empty) ? first.split("\n") : [];
  };
  const shot = withScreenshot ? await executeTool("browser_screenshot", {}, id, excluded) : undefined;
  const image = shot?.ok ? shot.content.find((c) => c.type === "image") : undefined;
  const report = bugReport({
    url: redactText(tab.url ?? ""),
    title: redactText(tab.title ?? ""),
    at: new Date(),
    userAgent: navigator.userAgent,
    ...(tab.width ? { viewport: `${tab.width}×${tab.height}` } : {}),
    console: await lines("browser_console", t("bg.noConsole")),
    network: await lines("browser_network", t("bg.noNetwork")),
    steps: recorded.length ? testFile(recorded, recordedStart) : "",
    ...(image?.type === "image" ? { screenshot: `data:${image.mimeType};base64,${image.data}` } : {}),
  });
  // Nothing else holds the debugger when no answer is running.
  if (!answering) await releaseAll();
  return report;
}

/** Reloads the active tab with the network recorded and returns the HAR: only the user asks for it. */
async function collectHar(): Promise<string> {
  // A reload would pull the page from under the answer.
  if (answering) throw new Error(t("har.busy"));
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error(t("bg.noActiveTab"));
  if (isExcluded(permState, tab.url)) throw new Error(excludedReason());
  if (isBlockedUrl(tab.url)) throw new Error(protectedReason());
  /** Whether the user excluded the site of an address. */
  const excluded = (u?: string) => isExcluded(permState, u);
  await hold(tab.id);
  try {
    const reloaded = await executeTool("browser_navigate", { url: "reload" }, tab.id, excluded);
    if (!reloaded.ok) throw new Error(reloaded.error);
    // Requests the page makes just after loading.
    await new Promise((r) => setTimeout(r, 1500));
    const entries = networkEntries(tab.id).filter((e) => !excluded(e.url));
    const tabId = tab.id;
    const bodies = await withDebugger(tabId, (send) => textBodies(entries, (requestId) => send("Network.getResponseBody", { requestId })));
    return toHar(entries, chrome.runtime.getManifest().version, bodies);
  } finally {
    await releaseAll();
  }
}

/** MCP connections of terminals that used the browser. */
const clients = new Set<number>();

/** Where the user's own actions must not be recorded. */
const unrecordable = (url?: string) => isExcluded(permState, url) || isBlockedUrl(url);

/** What to look at when the QA case being answered ends; undefined when no case is. */
let caseEnd: { checks: string[]; screenshot: boolean } | undefined;

/** Runs the case's written checks and pictures the page, through the same path and permissions as any tool call. */
async function endCase(): Promise<void> {
  const wanted = caseEnd;
  caseEnd = undefined;
  if (!wanted) return;
  const results = await runChecks(wanted.checks, handleToolCall);
  const screenshot = wanted.screenshot ? screenshotOf(await handleToolCall("browser_screenshot", {})) : undefined;
  broadcast({ type: "suite.checked", results, ...(screenshot ? { screenshot } : {}) });
}

/** Handles one message from the native host: tool calls, Copilot's requests, session state and the end of an answer. */
async function onHubMessage(msg: HubToExt, from: chrome.runtime.Port): Promise<void> {
  // A restarted hub numbers its calls and requests from scratch: a late reply would answer the wrong one.
  const reply = (m: object) => {
    if (hub === from) from.postMessage(m);
  };
  switch (msg.type) {
    case "tool.call": {
      // The panel's own calls end with its answer, and its connection never closes while it lives.
      if (msg.client !== undefined && !msg.panel) clients.add(msg.client);
      const session = msg.panel ? "panel" : `client:${msg.client}`;
      const result = await handleToolCall(msg.name, msg.args, msg.panel, session);
      reply({ type: "tool.result", callId: msg.callId, result });
      break;
    }
    case "client.gone":
      forgetTargets(`client:${msg.client}`);
      // Mocks, emulation and recording stay for as long as someone who may have set them is there.
      if (clients.delete(msg.client) && !clients.size && !answering) void serialized(releaseAll);
      break;
    case "permission.request": {
      const id = `p${msg.requestId}`;
      const optionId = await ask<string | null>(
        id,
        { type: "permission", id, requestId: msg.requestId, title: msg.title, options: msg.options, detail: msg.detail },
        0,
        null,
      );
      reply({ type: "permission.reply", requestId: msg.requestId, optionId });
      break;
    }
    case "permission.cancelled":
      // copilot withdrew the request (cancel/exit): drop the card; the hub ignores the resulting reply.
      pending.get(`p${msg.requestId}`)?.resolve(null);
      break;
    case "question.request": {
      const id = `q${msg.requestId}`;
      const answer = await ask<QuestionAnswer | null>(id, { type: "question", id, requestId: msg.requestId, question: msg.question }, 0, null);
      reply({ type: "question.reply", requestId: msg.requestId, answer: answer ?? { action: "cancel" } });
      break;
    }
    case "question.cancelled":
      pending.get(`q${msg.requestId}`)?.resolve(null);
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
    case "effort":
      lastEffort = msg;
      broadcast({ type: "hub", msg });
      break;
    case "agentMode":
      lastAgentMode = msg;
      broadcast({ type: "hub", msg });
      break;
    case "tokens":
      lastTokens = msg;
      broadcast({ type: "hub", msg });
      break;
    case "usage":
      lastUsage = msg;
      broadcast({ type: "hub", msg });
      break;
    case "agents":
    case "sessions":
      broadcast({ type: "hub", msg });
      break;
    case "prompt.done":
    case "prompt.error":
      // Before the debugger is released and before the panel decides the case.
      if (msg.type === "prompt.done" && msg.stopReason === "end_turn") await endCase();
      caseEnd = undefined;
      endAnswer();
      notifyAnswer(msg.type === "prompt.done");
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

const ANSWER_NOTIFICATION = "answer-ready";

/** With no panel open, say that the answer is waiting. */
function notifyAnswer(ok: boolean): void {
  if (panels.size > 0) return;
  const message = t(ok ? "notification.done" : "notification.failed");
  chrome.notifications.create(ANSWER_NOTIFICATION, { type: "basic", iconUrl: "icon128.png", title: PRODUCT_NAME, message }).catch(() => {});
}

/** A new hub said hello: warn when it was installed from another version of the extension. */
function checkHostVersion(): void {
  const ext = chrome.runtime.getManifest().version;
  hostMismatch = hostVersion === ext ? undefined : { type: "host.mismatch", host: hostVersion ?? null, ext };
  if (hostMismatch) broadcast(hostMismatch);
}

/** Opens the connection to the native host, retrying with growing delays when it drops. */
function connectHub(): void {
  if (hub) return;
  clearTimeout(hubRetryTimer);
  hubRetryTimer = undefined;
  const port = chrome.runtime.connectNative(HOST_NAME);
  hub = port;
  hubBackoff.connected(Date.now());
  port.onMessage.addListener((msg: HubToExt) => void onHubMessage(msg, port));
  // The hub's own messages (errors, terminal replies) follow the panel's language.
  void permReady.then(() => {
    if (hub === port) port.postMessage({ type: "lang", value: getLang() } satisfies ExtToHub);
  });
  port.onDisconnect.addListener(() => {
    lastDisconnect = chrome.runtime.lastError?.message ?? t("bg.hostEnded");
    hub = undefined;
    // Queued calls belong to an answer that is gone.
    dropWaiting("bg.cancelled");
    clients.clear();
    forgetTargets();
    caseEnd = undefined;
    endAnswer();
    iconAnimator.stop();
    lastStatus = undefined;
    lastModels = undefined;
    lastEffort = undefined;
    lastAgentMode = undefined;
    lastUsage = undefined;
    lastTokens = undefined;
    lastCommands = undefined;
    lastSession = undefined;
    hostVersion = undefined;
    hostMismatch = undefined;
    void hideOverlay();
    void serialized(releaseAll);
    // Nobody can receive the answers any more: deny pending confirmations, drop permission cards.
    for (const entry of [...pending.values()]) entry.resolve(null);
    // Keep trying, also with no panel open: terminal tools need the hub too.
    hubBackoff.disconnected(Date.now());
    const retryMs = hubBackoff.next();
    hubRetryTimer = setTimeout(connectHub, retryMs);
    broadcast({ type: "hub.disconnected", message: lastDisconnect ?? t("bg.hostNotConnected"), retryMs });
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
  if (lastEffort) port.postMessage({ type: "hub", msg: lastEffort } satisfies SwToPanel);
  if (lastUsage) port.postMessage({ type: "hub", msg: lastUsage } satisfies SwToPanel);
  if (lastTokens) port.postMessage({ type: "hub", msg: lastTokens } satisfies SwToPanel);
  if (recordingTab() !== undefined) port.postMessage({ type: "record.state", on: true } satisfies SwToPanel);
  if (lastAgentMode) port.postMessage({ type: "hub", msg: lastAgentMode } satisfies SwToPanel);
  if (lastCommands) port.postMessage({ type: "hub", msg: lastCommands } satisfies SwToPanel);
  for (const m of history) port.postMessage(m);
  for (const e of pending.values()) port.postMessage(e.message);
  if (pendingFromMenu) {
    port.postMessage(pendingFromMenu);
    pendingFromMenu = undefined;
  }
  port.onDisconnect.addListener(() => panels.delete(port));
  port.onMessage.addListener((m: PanelToSw) => void onPanelMessage(port, m));
});

/** Handles one message from a side panel. */
async function onPanelMessage(port: chrome.runtime.Port, m: PanelToSw): Promise<void> {
  switch (m.type) {
    case "hub":
      if (!hub) {
        port.postMessage({ type: "hub.disconnected", message: lastDisconnect ?? t("bg.hostNotConnected") } satisfies SwToPanel);
        return;
      }
      if (m.msg.type === "session.start") {
        // another panel already started a session: ignore the duplicate.
        if (lastStatus?.type === "status" && lastStatus.copilot === "starting") return;
        history = [];
        recorded = [];
        forgetTargets("panel");
        caseEnd = undefined;
        lastUsage = undefined;
        lastTokens = undefined;
        markDownloadsStart();
        lastEffort = undefined;
        lastAgentMode = undefined;
        // The hub reports nothing for the answer a new session replaces: wind it up here.
        if (answering) {
          dropWaiting("bg.cancelled");
          void serialized(releaseAll);
        }
        endAnswer();
      }
      if (m.msg.type === "cancel") {
        // Without a panel answer the waiting cards are the terminal's: Stop is not about them.
        if (answering) dropWaiting("bg.cancelled");
        else turnHosts.clear();
      }
      if (m.msg.type === "prompt") {
        stoppedUntil = 0;
        answering = true;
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
    case "question.reply":
      pending.get(m.id)?.resolve(m.answer);
      break;
    case "highlight":
    case "page.hints":
      try {
        await permReady;
        const tab = m.type === "highlight" ? await chrome.tabs.get(m.target.tabId) : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
        if (!tab?.id || isExcluded(permState, tab.url) || isBlockedUrl(tab.url)) break;
        if (m.type === "highlight") await highlight(tab.id, m.target.ref);
        else port.postMessage({ type: "page.hints.result", ...(await hintsOf(tab.id)) } satisfies SwToPanel);
      } catch {
        // The tab is gone or cannot be scripted: nothing to show.
      }
      break;
    case "file.reply":
      pending.get(m.id)?.resolve(m.file);
      break;
    case "record.user":
      try {
        await permReady;
        if (m.on) {
          const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          if (!tab?.id || isExcluded(permState, tab.url) || isBlockedUrl(tab.url)) throw new Error(excludedReason());
          await startRecording(tab.id, tab.url, unrecordable);
        } else port.postMessage({ type: "recording", code: await stopRecording() } satisfies SwToPanel);
      } catch (e) {
        port.postMessage({ type: "notice", text: errorText(e) } satisfies SwToPanel);
      }
      broadcast({ type: "record.state", on: recordingTab() !== undefined });
      break;
    case "bug.report":
      try {
        await permReady;
        port.postMessage({ type: "bug.report.result", markdown: await serialized(() => collectBug(m.screenshot !== false)) } satisfies SwToPanel);
      } catch (e) {
        port.postMessage({ type: "bug.report.result", error: errorText(e) } satisfies SwToPanel);
      }
      break;
    case "suite.checks":
      caseEnd = { checks: m.checks, screenshot: m.screenshot === true };
      // Recording must start before the case acts.
      if (needsRecording({ action: "", expected: "", checks: m.checks })) await handleToolCall("browser_console", {});
      break;
    case "suite.start": {
      const opened = await handleToolCall("browser_navigate", { url: startUrl(m.url) ?? "" }, true);
      port.postMessage({ type: "suite.started", ...(opened.ok ? {} : { error: opened.error }) } satisfies SwToPanel);
      break;
    }
    case "har.export":
      try {
        await permReady;
        port.postMessage({ type: "har.result", har: await serialized(collectHar) } satisfies SwToPanel);
      } catch (e) {
        port.postMessage({ type: "har.result", error: errorText(e) } satisfies SwToPanel);
      }
      break;
    case "recording.export":
      port.postMessage({ type: "recording", code: recorded.length ? testFile(recorded, recordedStart) : "" } satisfies SwToPanel);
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
    case "pick":
      try {
        await permReady;
        const element = await pickOnActiveTab((url) => isExcluded(permState, url), t("pick.hint"));
        port.postMessage({ type: "pick.result", element } satisfies SwToPanel);
      } catch (e) {
        port.postMessage({ type: "pick.result", error: errorText(e) } satisfies SwToPanel);
      }
      break;
    case "page.context":
      try {
        await permReady;
        const context = await getPageContext((url) => isExcluded(permState, url), m.tabId);
        port.postMessage({ type: "page.context.result", context } satisfies SwToPanel);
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
  void reviveSelectionButton();
  void permReady.then(() => {
    for (const m of MENUS) chrome.contextMenus.create({ id: m.id, title: t(m.title), contexts: [...m.contexts] }, () => void chrome.runtime.lastError);
  });
});

/** Tabs open before an install or update keep a disconnected selection button, or none: give them a working one. */
async function reviveSelectionButton(): Promise<void> {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }).catch(() => []);
  for (const { id } of tabs) {
    // Some pages (the web store, an error page) refuse scripts.
    if (id !== undefined) await chrome.scripting.executeScript({ target: { tabId: id }, files: ["selection-button.js"] }).catch(() => {});
  }
}

const MAX_SELECTION = 10_000;
/** Packs selected text with the page it comes from, truncated. */
const selectionOf = (text: string, tab: chrome.tabs.Tab | undefined, url?: string): Selection => ({
  text: text.slice(0, MAX_SELECTION),
  title: tab?.title ?? "",
  url: url ?? tab?.url ?? "",
});

/** Hands a message to the panel, or keeps it until one connects. */
function toPanel(message: SwToPanel): void {
  if (panels.size > 0) broadcast(message);
  else pendingFromMenu = message;
}

/** open() must run within the user's gesture, before any await. */
function openPanel(tab: chrome.tabs.Tab | undefined): void {
  if (tab?.windowId !== undefined) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
}

/** The panel message for an action on selected text; a notice when the site is excluded. */
function selectionMessage(action: SelectionMessage["action"], selection: Selection): SwToPanel {
  if (isExcluded(permState, selection.url)) return { type: "notice", text: t("menu.excluded") };
  return action === "explain" ? { type: "composer.run", prompt: t("menu.explain.prompt"), selection } : { type: "selection.add", selection };
}

/** The panel message for a context menu click. */
function menuMessage(info: chrome.contextMenus.OnClickData, tab: chrome.tabs.Tab | undefined): SwToPanel | undefined {
  if (isExcluded(permState, info.pageUrl) || isExcluded(permState, info.linkUrl)) return { type: "notice", text: t("menu.excluded") };
  const selection = info.selectionText ? selectionOf(info.selectionText, tab, info.pageUrl) : undefined;
  switch (info.menuItemId) {
    case SELECTION_MENU:
      return selection && { type: "selection.add", selection };
    case "explain-selection":
      return selection && { type: "composer.run", prompt: t("menu.explain.prompt"), selection };
    case "translate-selection":
      return selection && { type: "composer.run", prompt: t("menu.translate.prompt"), selection };
    case "summarize-page":
      return tab?.id === undefined ? undefined : { type: "composer.run", prompt: t("chip.summary.prompt"), tab: { id: tab.id, title: tab.title ?? "" } };
    case "ask-link":
      return info.linkUrl ? { type: "composer.insert", text: info.linkUrl } : undefined;
    default:
      return undefined;
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  openPanel(tab);
  void permReady.then(() => {
    const message = menuMessage(info, tab);
    if (message) toPanel(message);
  });
});

// The button next to selected text. Only our content script can send this (web pages cannot).
// Also the overlay's Stop button.
chrome.runtime.onMessage.addListener((m: SelectionMessage | StopMessage | RecordedMessage | FrameLoadedMessage | PageErrorMessage, sender) => {
  if (sender.id !== chrome.runtime.id || !sender.tab) return;
  if (m?.type === "stop") return void stopAll();
  if (m?.type === "page.error") {
    const { id, url } = sender.tab;
    return void permReady.then(() => id !== undefined && !isExcluded(permState, url) && pageError(id, pending.size > 0));
  }
  // sender.origin is the inherited one for about: frames, which have no address of their own.
  if (m?.type === "recorded") {
    if (isExcluded(permState, sender.url) || (sender.origin !== "null" && isExcluded(permState, sender.origin))) return;
    return addLine(sender.tab.id, String(m.line));
  }
  if (m?.type === "frame.loaded") {
    const { id, url } = sender.tab;
    return void (id !== undefined && pageLoaded(id, url, unrecordable));
  }
  if (m?.type !== "selection" || !m.text) return;
  openPanel(sender.tab);
  void permReady.then(() => toPanel(selectionMessage(m.action, selectionOf(String(m.text), sender.tab, sender.url))));
});

chrome.tabs?.onRemoved?.addListener((tabId) => clearErrors(tabId));
// A new page starts from zero.
chrome.tabs?.onUpdated?.addListener((tabId, change) => {
  if (change.status === "loading") clearErrors(tabId);
});

// The recording script does not survive a page load: put it back.
chrome.tabs?.onUpdated?.addListener((tabId, change, tab) => {
  if (change.status === "complete" && tabId === recordingTab()) void pageLoaded(tabId, tab.url, unrecordable);
});
// Alt+Shift+S: the same, from the keyboard.
chrome.commands?.onCommand.addListener((command, tab) => {
  if (command !== "add-selection" || tab?.id === undefined) return;
  openPanel(tab);
  void permReady.then(async () => {
    const text = await selectedText(tab.id!).catch(() => "");
    if (text) toPanel(selectionMessage("add", selectionOf(text, tab)));
  });
});
connectHub();
