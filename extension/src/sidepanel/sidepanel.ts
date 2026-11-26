import type { CopilotState, HubToExt, PromptBlock } from "../../../shared/protocol";
import { DEFAULT_PERMISSIONS, type Mode, type PermissionState } from "../background/permissions";
import type { ConfirmChoice, PageContext, PanelToSw, SwToPanel } from "../messages";
import { renderMarkdown } from "./markdown";
import { describeUpdate, type UpdateView } from "./updates";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");
const modeEl = $<HTMLSelectElement>("mode");
const cwdEl = $<HTMLInputElement>("cwd");
const allowlistEl = $("allowlist");
const bannerEl = $("banner");
const messagesEl = $("messages");
const requestsEl = $("requests");
const inputEl = $<HTMLTextAreaElement>("input");
const attachEl = $<HTMLInputElement>("attach");
const sendEl = $<HTMLButtonElement>("send");
const stopEl = $<HTMLButtonElement>("stop");

const STATUS_LABEL: Record<CopilotState, string> = { idle: "In attesa", starting: "Avvio di Copilot…", ready: "Pronto", error: "Errore", exited: "Sessione terminata" };

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 5000;
/** A connection that lived this long resets the reconnect backoff. */
const STABLE_CONNECTION_MS = 5000;

let port: chrome.runtime.Port;
let portAlive = false;
let connectedAt = 0;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let agentEl: HTMLElement | null = null;
let agentText = "";
let ready = false;
let busy = false;
let submitting = false;
let perm: PermissionState = DEFAULT_PERMISSIONS;
let pageContextResolver: ((r: { context?: PageContext; error?: string }) => void) | null = null;
const toolEls = new Map<string, HTMLElement>();
const cards = new Map<string, HTMLElement>();

const settingsReady = chrome.storage.local
  .get(["perm", "cwd"])
  .then((r) => {
    perm = (r.perm as PermissionState | undefined) ?? DEFAULT_PERMISSIONS;
    modeEl.value = perm.mode;
    cwdEl.value = (r.cwd as string | undefined) ?? "";
    renderAllowlist();
  })
  .catch(() => {});

function scrollToEnd(): void {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function add(cls: string, text = ""): HTMLElement {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  messagesEl.append(el);
  scrollToEnd();
  return el;
}

const endAgent = () => {
  agentEl = null;
  agentText = "";
};

function refreshComposer(): void {
  sendEl.disabled = !ready || busy || submitting;
  stopEl.hidden = !busy;
}

function setBusy(b: boolean): void {
  busy = b;
  refreshComposer();
}

function setStatus(text: string, cls: string): void {
  statusEl.textContent = text;
  statusEl.className = `status ${cls}`;
}

function showBanner(text: string | null): void {
  bannerEl.hidden = !text;
  bannerEl.textContent = text ?? "";
}

function clearTranscript(): void {
  messagesEl.replaceChildren();
  toolEls.clear();
  endAgent();
  setBusy(false);
}

function renderUpdate(v: UpdateView): void {
  if (!v) return;
  if (v.kind === "agent-text") {
    agentText += v.text;
    agentEl ??= add("msg agent");
    agentEl.replaceChildren(renderMarkdown(agentText));
    scrollToEnd();
    return;
  }
  endAgent();
  if (v.kind === "tool") {
    let el = toolEls.get(v.id);
    if (!el) {
      el = add("tool");
      toolEls.set(v.id, el);
      el.dataset.title = v.title ?? "Tool";
    }
    if (v.title) el.dataset.title = v.title;
    el.textContent = `⚙ ${el.dataset.title}${v.status ? ` — ${v.status}` : ""}`;
  } else if (v.kind === "plan") {
    const ul = document.createElement("ul");
    ul.className = "plan";
    for (const e of v.entries) {
      const li = document.createElement("li");
      li.textContent = `${e.status === "completed" ? "✔" : e.status === "in_progress" ? "▶" : "○"} ${e.content}`;
      ul.append(li);
    }
    add("msg").append(ul);
  } else {
    add("msg notice", v.text);
  }
}

async function startSession(): Promise<void> {
  await settingsReady;
  post({ type: "hub", msg: { type: "session.start", cwd: cwdEl.value } });
}

function onHub(msg: HubToExt): void {
  switch (msg.type) {
    case "status":
      showBanner(null);
      setStatus(STATUS_LABEL[msg.copilot] + (msg.message ? `: ${msg.message}` : ""), msg.copilot);
      ready = msg.copilot === "ready";
      // The service worker drops its history on session.start: mirror that in every open panel.
      if (msg.copilot === "starting") clearTranscript();
      if (msg.copilot === "idle") void startSession();
      if (!ready) setBusy(false);
      refreshComposer();
      break;
    case "session.update":
      renderUpdate(describeUpdate(msg.update));
      break;
    case "prompt.done":
      endAgent();
      setBusy(false);
      if (msg.stopReason !== "end_turn") add("msg notice", `Interrotto (${msg.stopReason}).`);
      break;
    case "prompt.error":
      endAgent();
      setBusy(false);
      add("msg notice error", `Errore: ${msg.message}`);
      break;
  }
}

function addCard(id: string, description: string, buttons: { label: string; onClick: () => void }[]): void {
  if (cards.has(id)) return;
  const card = document.createElement("div");
  card.className = "card";
  const p = document.createElement("div");
  p.textContent = description;
  const row = document.createElement("div");
  row.className = "buttons";
  for (const b of buttons) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = b.label;
    btn.onclick = () => {
      removeCard(id);
      b.onClick();
    };
    row.append(btn);
  }
  card.append(p, row);
  cards.set(id, card);
  requestsEl.append(card);
}

function removeCard(id: string): void {
  cards.get(id)?.remove();
  cards.delete(id);
}

function resolvePageContext(r: { context?: PageContext; error?: string }): void {
  const resolve = pageContextResolver;
  pageContextResolver = null;
  resolve?.(r);
}

function connect(): void {
  reconnectTimer = undefined;
  const p = chrome.runtime.connect({ name: "sidepanel" });
  port = p;
  portAlive = true;
  connectedAt = Date.now();
  p.onMessage.addListener(onMessage);
  p.onDisconnect.addListener(() => onDisconnect(p));
}

/** The service worker went away (idle timeout, crash, update): reset and reconnect. */
function onDisconnect(p: chrome.runtime.Port): void {
  void chrome.runtime.lastError;
  if (p !== port || !portAlive) return;
  portAlive = false;
  ready = false;
  resolvePageContext({ error: "connessione al service worker persa" });
  // The new service worker replays its own history and pending requests on connect.
  clearTranscript();
  for (const id of [...cards.keys()]) removeCard(id);
  showBanner(null);
  setStatus("Service worker disconnesso, riconnessione…", "error");
  refreshComposer();
  if (reconnectTimer) return;
  if (Date.now() - connectedAt >= STABLE_CONNECTION_MS) reconnectDelay = RECONNECT_MIN_MS;
  reconnectTimer = setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
}

function post(m: PanelToSw): boolean {
  try {
    port.postMessage(m);
    return true;
  } catch (e) {
    // The port died before its onDisconnect fired: the new service worker would not know this request.
    onDisconnect(port);
    add("msg notice error", `Messaggio non inviato (${e instanceof Error ? e.message : String(e)}): riprova dopo la riconnessione.`);
    return false;
  }
}

function onMessage(m: SwToPanel): void {
  switch (m.type) {
    case "hub":
      onHub(m.msg);
      break;
    case "hub.disconnected":
      // Pending cards are removed by the request.resolved messages the service worker sends first.
      ready = false;
      setStatus("Host non connesso", "error");
      setBusy(false);
      showBanner(
        `Host nativo non disponibile (${m.message}).\n\nInstallalo dal terminale nella cartella del progetto:\n  npm run install-host -- --extension-id ${chrome.runtime.id}\npoi ricarica l'estensione.`,
      );
      break;
    case "user.prompt":
      endAgent();
      add("msg user", m.text);
      setBusy(true);
      break;
    case "confirm": {
      const reply = (choice: ConfirmChoice) => post({ type: "confirm.reply", id: m.id, choice });
      const buttons = [{ label: "Consenti", onClick: () => reply("allow") }];
      if (m.canAlwaysAllow) buttons.push({ label: "Consenti sempre per questo sito", onClick: () => reply("always") });
      buttons.push({ label: "Nega", onClick: () => reply("deny") });
      addCard(m.id, `🌐 ${m.description}`, buttons);
      break;
    }
    case "permission":
      addCard(m.id, `🔐 ${m.title}`, [
        ...m.options.map((o) => ({ label: o.name, onClick: () => post({ type: "permission.reply", id: m.id, requestId: m.requestId, optionId: o.optionId }) })),
        { label: "Annulla", onClick: () => post({ type: "permission.reply", id: m.id, requestId: m.requestId, optionId: null }) },
      ]);
      break;
    case "request.resolved":
      removeCard(m.id);
      break;
    case "tool.activity":
      endAgent();
      add("activity", `🌐 ${m.name} — ${m.status}${m.detail ? `: ${m.detail}` : ""}`);
      break;
    case "page.context.result":
      resolvePageContext(m);
      break;
  }
}

function requestPageContext(): Promise<{ context?: PageContext; error?: string }> {
  return new Promise((resolve) => {
    pageContextResolver = resolve;
    post({ type: "page.context" });
  });
}

async function submit(): Promise<void> {
  const text = inputEl.value.trim();
  if (!text || !ready || busy || submitting) return;
  submitting = true;
  refreshComposer();
  try {
    const blocks: PromptBlock[] = [{ type: "text", text }];
    if (attachEl.checked) {
      const r = await requestPageContext();
      if (r.context) {
        blocks.push({ type: "resource", resource: { uri: r.context.url, mimeType: "text/plain", text: `# ${r.context.title}\n\n${r.context.text}` } });
      } else {
        add("msg notice error", `Impossibile allegare la pagina: ${r.error}`);
      }
    }
    // The service worker may have restarted while the page context was being read.
    if (!ready) return;
    if (post({ type: "hub", msg: { type: "prompt", blocks } })) inputEl.value = "";
  } finally {
    submitting = false;
    refreshComposer();
  }
}

function renderAllowlist(): void {
  allowlistEl.replaceChildren(
    ...perm.allowlist.map((host) => {
      const li = document.createElement("li");
      li.textContent = host;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "Rimuovi";
      rm.onclick = () => chrome.storage.local.set({ perm: { ...perm, allowlist: perm.allowlist.filter((h) => h !== host) } });
      li.append(rm);
      return li;
    }),
  );
}

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  void submit();
});
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void submit();
  }
});
stopEl.onclick = () => void post({ type: "hub", msg: { type: "cancel" } });
$("new-session").onclick = () => void startSession();
modeEl.onchange = () => chrome.storage.local.set({ perm: { ...perm, mode: modeEl.value as Mode } });
cwdEl.onchange = () => chrome.storage.local.set({ cwd: cwdEl.value });

connect();

chrome.storage.onChanged.addListener((changes) => {
  if (changes.perm?.newValue) {
    perm = changes.perm.newValue as PermissionState;
    modeEl.value = perm.mode;
    renderAllowlist();
  }
});
