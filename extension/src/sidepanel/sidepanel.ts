import type { CopilotState, HubToExt, ImageData, ModelInfo, PromptBlock } from "../../../shared/protocol";
import { DEFAULT_PERMISSIONS, hostOf, isExcluded, type Mode, type PermissionState } from "../background/permissions";
import type { ConfirmChoice, PageContext, PanelToSw, Selection, SwToPanel } from "../messages";
import { renderMarkdown } from "./markdown";
import { mentionAt, pushHistory, quote } from "./composer";
import { NO_INSTRUCTIONS, dueInstructions, type Instructions } from "./instructions";
import { renderSwatches } from "./swatches";
import { expandSlash, fillVariables, isValidName, needsPage, savePrompt, type SavedPrompt } from "./saved-prompts";
import { answerText, questionCard } from "./question-card";
import { argChoices, argEntries, isCopilotCommand, menuEntries, missingArgument, tabEntries, type MenuEntry } from "./command-menu";
import type { CommandInfo } from "../../../shared/commands";
import { overlayView } from "../background/overlay-labels";
import { describeUpdate, instructionsBlock, pageMarker, selectionBlock, titleRequest, splitTitle, stripPage, type UpdateView } from "./updates";
import { renameChat, searchChats, togglePin, type ChatEntry } from "../chats";
import { download, fileName } from "./download";
import { transcript } from "./transcript";
import { MAX_IMAGES, dataUrl, readImage } from "./images";
import { RecoveryBudget } from "./recovery";
import { botState, setBot } from "./robot";
import { getLang, localize, resolveLang, setLang, t, type Key, type Lang } from "../i18n";
import { DEFAULT_THEME, applyTheme, type Scheme, type ThemeSettings } from "./theme";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");
const chatTitleEl = $("chat-title");
const modeEl = $<HTMLFieldSetElement>("mode");
const bannerEl = $("banner");
const bannerTextEl = $("banner-text");
const bannerRetryEl = $<HTMLButtonElement>("banner-retry");
const hostWarningEl = $("host-warning");
const chatEl = $("chat");
const messagesEl = $("messages");
const thinkingEl = $("thinking");
// jsdom-like environments have no matchMedia: treat them as "no preference".
const reducedMotion: Pick<MediaQueryList, "matches" | "addEventListener"> = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? {
  matches: false,
  addEventListener: () => {},
};
reducedMotion.addEventListener("change", () => post({ type: "motion", reduce: reducedMotion.matches }));
const thinkingTextEl = $("thinking-text");
const debugEl = $<HTMLInputElement>("debug");
const modelEl = $<HTMLSelectElement>("model");
const historyEl = $("history");
const chatListEl = $("chat-list");
const chatSearchEl = $<HTMLInputElement>("chat-search");
/** The chat whose title is being edited in the list. */
let renaming: string | undefined;
const MAX_MENTIONS = 5;
/** Tabs whose content goes with the next prompt, picked with `@`. */
let mentions: { id: number; title: string }[] = [];
let instructions: Instructions = NO_INSTRUCTIONS;
/** Instructions already sent in this session. */
let sentInstructions = new Set<string>();
const MAX_SNIPPETS = 5;
/** Page selections that go with the next prompt. */
let snippets: Selection[] = [];
/** A context menu action waiting for Copilot to be ready. */
let pendingRun: Extract<SwToPanel, { type: "composer.run" }> | undefined;
const mentionsEl = $("mentions");
const pickEl = $<HTMLButtonElement>("pick");
/** The blocks of the last prompt sent from this panel, for "regenerate". */
let lastBlocks: PromptBlock[] | undefined;
const selectionEl = $<HTMLInputElement>("selection-button");
let cwd = "";
const chatEmptyEl = $("chat-empty");
const schemeEl = $<HTMLSelectElement>("scheme");
const themesEl = $<HTMLFieldSetElement>("themes");
const requestsEl = $("requests");
const inputEl = $<HTMLTextAreaElement>("input");
const attachEl = $<HTMLInputElement>("attach");
const sendEl = $<HTMLButtonElement>("send");
const stopEl = $<HTMLButtonElement>("stop");
const composerEl = $<HTMLFormElement>("composer");
const thumbsEl = $("thumbs");
const imageFileEl = $<HTMLInputElement>("image-file");
const chipEls = [...document.querySelectorAll<HTMLButtonElement>(".chip")];
const welcomePromptsEl = $("welcome-prompts");
const MAX_WELCOME_PROMPTS = 4;

const TOOL_STATUS: Record<string, Key> = {
  pending: "tool.pending",
  in_progress: "tool.running",
  completed: "tool.done",
  failed: "tool.failed",
  running: "tool.running",
  done: "tool.done",
  denied: "tool.denied",
  error: "tool.failed",
};

function setMode(mode: Mode): void {
  for (const r of modeEl.querySelectorAll<HTMLInputElement>("input[name=mode]")) r.checked = r.value === mode;
  $("all-warning").hidden = mode !== "all";
}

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
/** The title found at the start of the current answer, already announced. */
let answerTitle: string | undefined;
/** Replayed user prompts may arrive in several chunks. */
let userEl: HTMLElement | null = null;
let userText = "";
let currentChat: string | undefined;
const recoveryBudget = new RecoveryBudget();
let recovering = false;
/** Images waiting to be sent with the next prompt. */
let pendingImages: ImageData[] = [];
let chats: ChatEntry[] = [];
let theme: ThemeSettings = DEFAULT_THEME;
let ready = false;
/** The last hub status, re-rendered when the language changes. */
let copilotStatus: { state: CopilotState; message?: string } | undefined;
let hostMismatch: { host: string | null; ext: string } | undefined;
let busy = false;
let submitting = false;
let perm: PermissionState = DEFAULT_PERMISSIONS;
let pageContextResolver: ((r: { context?: PageContext; error?: string }) => void) | null = null;
const toolEls = new Map<string, HTMLElement>();
const cards = new Map<string, HTMLElement>();

/** Sent prompts recalled with ↑/↓; `recall` is -1 while editing the draft. */
let promptHistory: string[] = [];
let savedPrompts: SavedPrompt[] = [];
/** Copilot's slash commands for this session, already filtered by the hub. */
let copilotCommands: CommandInfo[] = [];
let menu: MenuEntry[] = [];
let models: ModelInfo[] = [];
let menuIndex = 0;
/** Esc closes the menu until the input changes. */
let menuDismissed = false;
let recall = -1;
let draft = "";

const settingsReady = chrome.storage.local
  .get(["perm", "cwd", "debug", "chats", "theme", "lang", "promptHistory", "savedPrompts", "instructions", "selectionButton"])
  .then((r) => {
    instructions = (r.instructions as Instructions | undefined) ?? NO_INSTRUCTIONS;
    savedPrompts = (r.savedPrompts as SavedPrompt[] | undefined) ?? [];
    renderSlash();
    renderWelcomePrompts();
    selectionEl.checked = r.selectionButton !== false;
    if (Array.isArray(r.promptHistory)) promptHistory = r.promptHistory.filter((p): p is string => typeof p === "string");
    applyLang(resolveLang(r.lang));
    setTheme({ ...DEFAULT_THEME, ...(r.theme as Partial<ThemeSettings> | undefined) });
    chats = (r.chats as ChatEntry[] | undefined) ?? [];
    renderChats();
    perm = (r.perm as PermissionState | undefined) ?? DEFAULT_PERMISSIONS;
    setMode(perm.mode);
    cwd = (r.cwd as string | undefined) ?? "";
    setDebug(r.debug === true);
  })
  .catch(() => {});

function isOverlayOpen(): boolean {
  if (document.querySelector("dialog[open]")) return true;
  try {
    return !!document.querySelector(":popover-open");
  } catch {
    return false; // environments without the popover API
  }
}

function scrollToEnd(): void {
  chatEl.scrollTop = chatEl.scrollHeight;
}

function add(cls: string, text = ""): HTMLElement {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  messagesEl.append(el);
  chatEl.classList.add("has-messages");
  scrollToEnd();
  return el;
}

function userTextEl(bubble: HTMLElement): HTMLElement {
  let t = bubble.querySelector<HTMLElement>(".msg-text");
  if (!t) {
    t = document.createElement("span");
    t.className = "msg-text";
    bubble.prepend(t);
  }
  return t;
}

/** Adds an image (or a placeholder when it was too big to replay) to a user bubble. */
function addUserImage(bubble: HTMLElement, img: { mimeType: string; data?: string }): void {
  let box = bubble.querySelector<HTMLElement>(".msg-images");
  if (!box) {
    box = document.createElement("div");
    box.className = "msg-images";
    bubble.append(box);
  }
  if (img.data) {
    const el = document.createElement("img");
    el.src = dataUrl({ mimeType: img.mimeType, data: img.data });
    el.alt = t("image.alt");
    box.append(el);
  } else {
    const el = document.createElement("span");
    el.className = "img-missing";
    el.textContent = t("image.missing");
    box.append(el);
  }
  scrollToEnd();
}

function renderThumbs(): void {
  thumbsEl.hidden = pendingImages.length === 0;
  thumbsEl.replaceChildren(
    ...pendingImages.map((img, i) => {
      const li = document.createElement("li");
      const el = document.createElement("img");
      el.src = dataUrl(img);
      el.alt = t("image.n", { n: i + 1 });
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "✕";
      rm.title = t("remove");
      rm.setAttribute("aria-label", t("image.remove", { n: i + 1 }));
      rm.onclick = () => {
        pendingImages = pendingImages.filter((p) => p !== img);
        renderThumbs();
        inputEl.focus();
      };
      li.append(el, rm);
      return li;
    }),
  );
}

async function addImages(files: Iterable<File>): Promise<void> {
  for (const file of files) {
    if (pendingImages.length >= MAX_IMAGES) {
      add("msg notice error", t("image.max", { n: MAX_IMAGES }));
      break;
    }
    try {
      pendingImages = [...pendingImages, await readImage(file)];
    } catch (e) {
      add("msg notice error", e instanceof Error ? e.message : String(e));
    }
    renderThumbs();
  }
}

const endAgent = () => {
  agentEl = null;
  agentText = "";
  answerTitle = undefined;
  userEl = null;
  userText = "";
};

function refreshComposer(): void {
  sendEl.disabled = !ready || busy || submitting;
  stopEl.hidden = !busy;
  sendEl.hidden = busy;
  for (const c of document.querySelectorAll<HTMLButtonElement>(".chip")) c.disabled = sendEl.disabled;
  thinkingEl.hidden = !busy || agentEl !== null;
  if (!thinkingEl.hidden) scrollToEnd();
}

/** A compact pill row: status dot + "label — status". */
function pill(el: HTMLElement, label: string, status?: string): void {
  el.dataset.status = status ?? "";
  const dot = document.createElement("span");
  dot.className = "dot";
  const text = document.createElement("span");
  text.className = "label";
  const statusKey = status ? TOOL_STATUS[status] : undefined;
  text.textContent = status ? `${label} — ${statusKey ? t(statusKey) : status}` : label;
  el.dataset.label = label;
  el.title = text.textContent;
  el.replaceChildren(dot, text);
}

const STEP_ICON: Record<string, string> = { done: "✔", denied: "⛔", error: "✖" };
/** The collapsible list of what Copilot did in the browser during the current answer. */
let stepsEl: HTMLDetailsElement | undefined;

function addStep(status: string, text: string, detail: string | undefined): void {
  if (!stepsEl?.isConnected) {
    stepsEl = document.createElement("details");
    stepsEl.className = "steps";
    stepsEl.append(document.createElement("summary"), document.createElement("ol"));
    messagesEl.append(stepsEl);
    chatEl.classList.add("has-messages");
  }
  const li = document.createElement("li");
  li.dataset.status = status;
  li.textContent = `${STEP_ICON[status] ?? ""} ${text}`;
  if (detail) li.title = detail;
  stepsEl.querySelector("ol")!.append(li);
  renderStepsSummary(stepsEl);
  scrollToEnd();
}

function renderStepsSummary(el: HTMLDetailsElement): void {
  const items = el.querySelectorAll("li");
  const last = items[items.length - 1]?.textContent ?? "";
  el.querySelector("summary")!.textContent = t("steps", { n: items.length, last });
}

function setDebug(on: boolean): void {
  debugEl.checked = on;
  document.body.classList.toggle("debug", on);
}

function setTheme(t: ThemeSettings): void {
  theme = t;
  applyTheme(document.documentElement, t);
  schemeEl.value = t.scheme;
  for (const r of themesEl.querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === t.preset;
  themesEl.hidden = !!t.contrast;
}

function saveTheme(t: ThemeSettings): void {
  // A cross-fade between the old and new colors.
  if (document.startViewTransition && !reducedMotion.matches) document.startViewTransition(() => setTheme(t));
  else setTheme(t);
  void chrome.storage.local.set({ theme: t });
}

function setBusy(b: boolean): void {
  busy = b;
  if (b) setBot("thinking");
  else if (botState() === "thinking" || botState() === "writing") setBot("idle");
  if (b) setStatus(thinkingTextEl.textContent || t("thinking"), "busy");
  else {
    thinkingTextEl.textContent = t("thinking");
    if (ready) setStatus(t("status.ready"), "ready");
  }
  refreshComposer();
}

/** What Copilot is doing now: in the thinking line and under the chat title. */
function setActivity(text: string): void {
  thinkingTextEl.textContent = text;
  if (busy) setStatus(text, "busy");
}

function renderHeader(): void {
  const title = chats.find((c) => c.id === currentChat)?.title ?? "Copilot";
  chatTitleEl.textContent = title;
  chatTitleEl.title = title;
}

function onTitle(title: string): void {
  if (!currentChat || !title) return;
  chats = renameChat(chats, currentChat, title);
  renderChats();
  post({ type: "chat.title", title });
}

function setStatus(text: string, cls: string): void {
  statusEl.textContent = text;
  statusEl.className = `status ${cls}`;
}

function renderCopilotStatus(): void {
  if (!copilotStatus || busy) return;
  const { state, message } = copilotStatus;
  setStatus(t(`status.${state}`) + (message ? `: ${message}` : ""), state);
}

/** Switches the panel language: static texts, then everything rendered from data. */
function applyLang(lang: Lang): void {
  setLang(lang);
  document.documentElement.lang = lang;
  DATE_FMT = dateFormat(lang);
  localize(document);
  if (!busy) thinkingTextEl.textContent = t("thinking");
  renderSwatches(themesEl);
  setTheme(theme);
  renderChats();
  renderMentions();
  renderCopilotStatus();
  renderHostWarning();
  for (const el of document.querySelectorAll<HTMLDetailsElement>(".steps")) renderStepsSummary(el);
  for (const el of document.querySelectorAll<HTMLElement>("[data-label-key]")) {
    el.dataset.label = t(el.dataset.labelKey as Key);
    el.setAttribute("aria-label", t(el.dataset.labelKey as Key));
  }
  for (const el of document.querySelectorAll<HTMLElement>(".tool, .activity")) {
    if (el.dataset.label) pill(el, el.dataset.label, el.dataset.status || undefined);
  }
}

function renderHostWarning(): void {
  hostWarningEl.hidden = !hostMismatch;
  hostWarningEl.textContent = hostMismatch ? t("hostMismatch", { host: hostMismatch.host ?? t("hostMismatch.old"), ext: hostMismatch.ext }) : "";
}

function showBanner(text: string | null, retry = false): void {
  bannerEl.hidden = !text;
  bannerTextEl.textContent = text ?? "";
  bannerRetryEl.hidden = !retry;
}

function clearTranscript(): void {
  messagesEl.replaceChildren();
  chatEl.classList.remove("has-messages");
  toolEls.clear();
  lastBlocks = undefined;
  sentInstructions = new Set();
  endAgent();
  setBusy(false);
}

function renderUpdate(v: UpdateView): void {
  if (!v) return;
  if (v.kind === "user-text") {
    if (!userEl) {
      endAgent();
      userEl = add("msg user");
      userEl.append(editButton(userEl));
    }
    userText += v.text;
    userTextEl(userEl).textContent = stripPage(userText);
    return;
  }
  if (v.kind === "user-image") {
    if (!userEl) {
      endAgent();
      userEl = add("msg user");
    }
    addUserImage(userEl, v);
    return;
  }
  if (v.kind === "agent-text") {
    userEl = null;
    userText = "";
    agentText += v.text;
    const { pending, title, body } = splitTitle(agentText);
    if (title && title !== answerTitle) {
      answerTitle = title;
      onTitle(title);
    }
    if (pending || !body) return;
    if (busy) {
      setStatus(t("status.writing"), "busy");
      if (botState() !== "writing") setBot("writing");
    }
    agentEl ??= add("msg agent");
    renderAnswer(agentEl, body);
    refreshComposer();
    scrollToEnd();
    return;
  }
  endAgent();
  refreshComposer();
  if (v.kind === "tool") {
    let el = toolEls.get(v.id);
    if (!el) {
      el = add("tool");
      toolEls.set(v.id, el);
      el.dataset.title = v.title ?? "Tool";
    }
    if (v.title) el.dataset.title = v.title;
    if (v.status) el.dataset.lastStatus = v.status;
    pill(el, el.dataset.title!, el.dataset.lastStatus);
    setActivity(el.dataset.title!);
    if (busy) setBot("thinking");
  } else if (v.kind === "plan") {
    const ul = document.createElement("ul");
    ul.className = "plan";
    for (const e of v.entries) {
      const li = document.createElement("li");
      li.dataset.status = e.status;
      li.textContent = `${e.status === "completed" ? "✔" : e.status === "in_progress" ? "▶" : "○"} ${e.content}`;
      ul.append(li);
    }
    add("msg plan-box").append(ul);
  } else {
    add("msg notice", v.text);
  }
}

/** The label is drawn from `data-label` by CSS, so it never ends up in the message text. */
function copyButton(getText: () => string, aria: Key): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "copy";
  b.dataset.label = t("copy");
  b.setAttribute("aria-label", t(aria));
  b.onclick = () => {
    navigator.clipboard.writeText(getText()).then(
      () => {
        b.dataset.label = t("copied");
        b.dataset.copied = "";
        setTimeout(() => {
          b.dataset.label = t("copy");
          delete b.dataset.copied;
        }, 1500);
      },
      () => {},
    );
  };
  return b;
}

/** A button whose label is drawn by CSS from `data-label`, like the copy one. */
function labelButton(cls: string, label: Key, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.dataset.label = t(label);
  b.dataset.labelKey = label;
  b.setAttribute("aria-label", t(label));
  b.onclick = onClick;
  return b;
}

/** Puts a sent prompt back in the composer, to change and send it again. */
function editButton(bubble: HTMLElement): HTMLButtonElement {
  return labelButton("edit-prompt", "edit", () => {
    inputEl.value = bubble.querySelector(".msg-text")?.textContent ?? "";
    inputEl.focus();
    inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
    recall = -1;
    renderSlash();
  });
}

const dropRetry = () => messagesEl.querySelectorAll(".retry").forEach((el) => el.remove());

/** Sends the last prompt again: only offered under the latest answer or error. */
function offerRetry(under: Element | null | undefined): void {
  dropRetry();
  const blocks = lastBlocks;
  if (!blocks || !under) return;
  (under.querySelector(".msg-actions") ?? under).append(
    labelButton("retry", "retry", () => {
      if (!ready || busy || submitting) return;
      dropRetry();
      post({ type: "hub", msg: { type: "prompt", blocks } });
    }),
  );
}

function renderAnswer(el: HTMLElement, body: string): void {
  el.dataset.source = body;
  el.replaceChildren(renderMarkdown(body));
  for (const code of el.querySelectorAll("pre > code")) code.parentElement!.append(copyButton(() => code.textContent ?? "", "copy.code"));
  const actions = document.createElement("div");
  actions.className = "msg-actions";
  actions.append(copyButton(() => body, "copy.answer"));
  el.append(actions);
}

/** Puts quoted page text at the top of the composer, keeping what the user already wrote below it. */
function insertQuote(text: string): void {
  const head = `${quote(text)}\n\n`;
  inputEl.value = head + inputEl.value;
  inputEl.focus();
  inputEl.setSelectionRange(head.length, head.length);
  recall = -1;
}

function rememberPrompt(text: string): void {
  promptHistory = pushHistory(promptHistory, text);
  recall = -1;
  void chrome.storage.local.set({ promptHistory }).catch(() => {});
}

/** ↑ at the start of the composer goes back in the prompt history, ↓ at the end goes forward. */
function recallPrompt(e: KeyboardEvent): boolean {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || promptHistory.length === 0) return false;
  const { selectionStart: start, selectionEnd: end, value } = inputEl;
  if (e.key === "ArrowUp" && start === 0 && end === 0 && recall < promptHistory.length - 1) {
    if (recall === -1) draft = value;
    recall++;
    inputEl.value = promptHistory[promptHistory.length - 1 - recall]!;
    inputEl.setSelectionRange(0, 0);
    return true;
  }
  if (e.key === "ArrowDown" && start === value.length && end === value.length && recall >= 0) {
    recall--;
    inputEl.value = recall === -1 ? draft : promptHistory[promptHistory.length - 1 - recall]!;
    inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
    return true;
  }
  return false;
}

const slashListEl = $("slash-list");

/** The command menu: saved prompts and Copilot commands matching a lone `/name` being typed. */
function renderSlash(reset = true): void {
  if (reset) {
    const value = inputEl.value;
    menu = menuDismissed ? [] : menuEntries(value, savedPrompts, copilotCommands);
    const missing = value.endsWith(" ") ? missingArgument(value, savedPrompts, copilotCommands) : undefined;
    if (!menuDismissed && missing) menu = [{ kind: "hint", name: value.trim(), detail: t(`menu.type.${missing}`) }];
    else if (!menuDismissed && menu.length === 0) menu = argEntries(value, savedPrompts, copilotCommands, models);
    menuIndex = Math.max(
      0,
      menu.findIndex((e) => e.command === "model" && e.arg === modelEl.value),
    );
  }
  const open = menu.length > 0;
  slashListEl.hidden = !open;
  inputEl.setAttribute("aria-expanded", String(open));
  if (open) inputEl.setAttribute("aria-activedescendant", `cmd-${menuIndex}`);
  else inputEl.removeAttribute("aria-activedescendant");
  slashListEl.replaceChildren(
    ...menu.map((entry, i) => {
      const li = document.createElement("li");
      li.id = `cmd-${i}`;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(i === menuIndex));
      li.dataset.kind = entry.kind;
      const name = document.createElement("span");
      name.className = "cmd-name";
      name.textContent = entry.kind === "arg" || entry.kind === "hint" ? entry.name : `${entry.kind === "tab" ? "@" : "/"}${entry.name}`;
      li.append(name);
      if (entry.hint) {
        const hint = document.createElement("span");
        hint.className = "cmd-hint";
        hint.textContent = entry.hint;
        li.append(" ", hint);
      }
      if (entry.kind === "saved") {
        const badge = document.createElement("span");
        badge.className = "cmd-badge";
        badge.textContent = t("menu.saved");
        li.append(" ", badge);
      }
      if (entry.command === "model" && entry.arg === modelEl.value) {
        const badge = document.createElement("span");
        badge.className = "cmd-badge";
        badge.textContent = t("menu.current");
        li.append(" ", badge);
      }
      const detail = document.createElement("span");
      detail.className = "cmd-desc";
      detail.textContent = entry.detail;
      li.append(detail);
      // Keep the focus in the input while clicking.
      li.onmousedown = (e) => e.preventDefault();
      li.onclick = () => completeSlash(entry);
      return li;
    }),
  );
  slashListEl.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
}

function renderMentions(): void {
  mentionsEl.hidden = mentions.length === 0 && snippets.length === 0;
  const chips = snippets.map((s) => {
    const li = document.createElement("li");
    li.className = "snippet";
    li.title = `${s.title}\n${s.text.slice(0, 600)}`;
    const text = document.createElement("span");
    text.textContent = `❝ ${s.text.replace(/\s+/g, " ").slice(0, 80)}`;
    const rm = chatButton("mention-del", "✕", t("selection.remove"), () => {
      snippets = snippets.filter((x) => x !== s);
      renderMentions();
      inputEl.focus();
    });
    li.append(text, rm);
    return li;
  });
  mentionsEl.replaceChildren(
    ...chips,
    ...mentions.map((m) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = `@${m.title}`;
      const rm = chatButton("mention-del", "✕", t("remove.named", { name: m.title }), () => {
        mentions = mentions.filter((x) => x !== m);
        renderMentions();
        inputEl.focus();
      });
      li.append(name, rm);
      return li;
    }),
  );
}

function addMention(id: number, title: string): void {
  if (mentions.some((m) => m.id === id)) return;
  if (mentions.length >= MAX_MENTIONS) {
    add("msg notice error", t("mention.max", { n: MAX_MENTIONS }));
    return;
  }
  mentions = [...mentions, { id, title }];
  renderMentions();
}

function addSnippet(selection: Selection): void {
  if (snippets.some((s) => s.text === selection.text && s.url === selection.url)) return;
  if (snippets.length >= MAX_SNIPPETS) {
    add("msg notice error", t("selection.max", { n: MAX_SNIPPETS }));
    return;
  }
  snippets = [...snippets, selection];
  renderMentions();
}

/** Lists the open tabs while an `@word` is being typed. */
async function renderTabMenu(): Promise<void> {
  const at = mentionAt(inputEl.value, inputEl.selectionStart);
  if (!at || menuDismissed || !chrome.tabs) return;
  const typed = inputEl.value;
  const tabs = await chrome.tabs.query({}).catch(() => []);
  // The input moved on while the tabs were being listed.
  if (inputEl.value !== typed) return;
  menu = tabEntries(
    tabs.filter((tab) => !isExcluded(perm, tab.url)),
    at.query,
  );
  menuIndex = 0;
  renderSlash(false);
}

function completeSlash(entry: MenuEntry): void {
  if (entry.kind === "hint") return;
  if (entry.kind === "tab") {
    const caret = inputEl.selectionStart;
    const at = mentionAt(inputEl.value, caret);
    if (at) {
      inputEl.value = inputEl.value.slice(0, at.start) + inputEl.value.slice(caret);
      inputEl.setSelectionRange(at.start, at.start);
    }
    addMention(entry.tabId!, entry.name);
    inputEl.focus();
    menu = [];
    renderSlash(false);
    return;
  }
  if (entry.kind === "arg") {
    runChoice(entry);
    return;
  }
  inputEl.value = `/${entry.name} `;
  inputEl.focus();
  inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
  renderSlash();
}

/** Runs a command with the picked argument. The model is switched here: Copilot only offers that in its terminal. */
function runChoice(entry: MenuEntry): void {
  if (entry.command !== "model") {
    const text = `/${entry.command} ${entry.arg}`.trim();
    if (askForText(text)) return;
    inputEl.value = text;
    menuDismissed = true;
    renderSlash();
    composerEl.requestSubmit();
    return;
  }
  modelEl.value = entry.arg!;
  switchModel();
  add("msg notice", t("model.switched", { name: entry.name }));
  inputEl.value = "";
  renderSlash();
  refreshComposer();
  inputEl.focus();
}

function switchModel(): void {
  post({ type: "hub", msg: { type: "model.set", modelId: modelEl.value } });
  void chrome.storage.local.set({ model: modelEl.value });
}

/** Leaves a command that needs a text in the composer, saying which, instead of sending it to fail. */
function askForText(typed: string): boolean {
  if (!missingArgument(typed, savedPrompts, copilotCommands)) return false;
  inputEl.value = `${typed} `;
  menuDismissed = false;
  renderSlash();
  inputEl.focus();
  return true;
}

/** `/model`, alone or with an unknown name, opens the list of models; a known one switches to it. */
function modelCommand(typed: string): boolean {
  const match = /^\/model(?:\s+(.*))?$/.exec(typed);
  const choices = match ? argChoices("model", copilotCommands, models) : [];
  if (choices.length === 0 || savedPrompts.some((p) => p.name === "model")) return false;
  const wanted = match![1]?.toLowerCase();
  const exact = choices.find((c) => c.arg!.toLowerCase() === wanted || c.name.toLowerCase() === wanted);
  if (exact) runChoice(exact);
  else {
    inputEl.value = "/model ";
    menuDismissed = false;
    renderSlash();
    inputEl.focus();
  }
  return true;
}

/** Arrow keys, Enter, Tab and Esc while the command menu is open. */
function menuKey(e: KeyboardEvent): boolean {
  if (menu.length === 0 || e.altKey || e.ctrlKey || e.metaKey) return false;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    menuIndex = (menuIndex + (e.key === "ArrowDown" ? 1 : -1) + menu.length) % menu.length;
    renderSlash(false);
    return true;
  }
  if (e.key === "Escape") {
    menuDismissed = true;
    renderSlash();
    return true;
  }
  if ((e.key === "Tab" || e.key === "Enter") && !e.shiftKey) {
    const entry = menu[menuIndex]!;
    if (entry.kind === "hint") return false;
    // A complete name sends on Enter; otherwise Enter and Tab complete it.
    const complete = (entry.kind === "saved" || entry.kind === "command") && inputEl.value === `/${entry.name}`;
    const opens = argChoices(entry.name, copilotCommands, models).length > 0 || missingArgument(inputEl.value, savedPrompts, copilotCommands);
    if (e.key === "Enter" && complete && !opens) return false;
    completeSlash(entry);
    return true;
  }
  return false;
}

/** The user's own prompts, one click away on the welcome screen. */
function renderWelcomePrompts(): void {
  welcomePromptsEl.replaceChildren(
    ...savedPrompts.slice(-MAX_WELCOME_PROMPTS).map((p) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.textContent = `⭐ /${p.name}`;
      chip.title = p.text;
      chip.disabled = sendEl.disabled;
      chip.onclick = () => {
        inputEl.value = `/${p.name}`;
        composerEl.requestSubmit();
      };
      return chip;
    }),
  );
}

/** Starts or resumes a session. `auto` marks a restart after a crash, which the recovery budget limits. */
async function startSession(resumeId?: string, auto = false): Promise<void> {
  recovering = auto;
  await settingsReady;
  const { model } = await chrome.storage.local.get("model").catch(() => ({}) as { model?: unknown });
  post({
    type: "hub",
    msg: { type: "session.start", cwd, ...(typeof model === "string" && model ? { model } : {}), ...(resumeId ? { resumeId } : {}) },
  });
}

const dateFormat = (lang: Lang) =>
  new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "it-IT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
let DATE_FMT = dateFormat("it");

const storeChats = (list: ChatEntry[]) => {
  chats = list;
  renderChats();
  void chrome.storage.local.set({ chats }).catch(() => {});
};

function chatButton(cls: string, symbol: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = symbol;
  b.title = label;
  b.setAttribute("aria-label", label);
  b.onclick = onClick;
  return b;
}

/** The title being edited: Enter or leaving the field saves, Esc gives up. */
function renameInput(c: ChatEntry): HTMLInputElement {
  const input = document.createElement("input");
  input.className = "chat-rename";
  input.value = c.title;
  input.setAttribute("aria-label", t("history.rename"));
  const finish = (save: boolean) => {
    if (renaming !== c.id) return;
    renaming = undefined;
    if (save) storeChats(renameChat(chats, c.id, input.value));
    else renderChats();
  };
  input.onkeydown = (e) => {
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    finish(e.key === "Enter");
  };
  input.onblur = () => finish(true);
  return input;
}

function renderChats(): void {
  renderHeader();
  const shown = searchChats(chats, chatSearchEl.value);
  chatEmptyEl.hidden = shown.length > 0;
  chatListEl.replaceChildren(
    ...shown.map((c) => {
      const li = document.createElement("li");
      if (c.id === currentChat) li.setAttribute("aria-current", "true");
      if (c.pinned) li.dataset.pinned = "";
      if (renaming === c.id) {
        li.append(renameInput(c));
        return li;
      }
      const open = document.createElement("button");
      open.type = "button";
      open.className = "chat-open";
      open.title = c.title;
      const title = document.createElement("span");
      title.textContent = c.title;
      const date = document.createElement("small");
      date.textContent = DATE_FMT.format(c.updatedAt);
      open.append(title, date);
      open.onclick = () => {
        (historyEl as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
        if (c.id !== currentChat) void startSession(c.id);
      };
      const pin = chatButton("chat-pin", "📌", t(c.pinned ? "history.unpin" : "history.pin"), () => storeChats(togglePin(chats, c.id)));
      pin.setAttribute("aria-pressed", String(!!c.pinned));
      const rename = chatButton("chat-edit", "✎", t("history.rename"), () => {
        renaming = c.id;
        renderChats();
        chatListEl.querySelector<HTMLInputElement>(".chat-rename")?.select();
      });
      const del = chatButton("chat-del", "✕", t("history.remove"), () => void chrome.storage.local.set({ chats: chats.filter((x) => x.id !== c.id) }));
      del.setAttribute("aria-label", t("remove.named", { name: c.title }));
      li.append(open, pin, rename, del);
      return li;
    }),
  );
}

/**
 * Restarts the session by itself when the hub or copilot went away: it resumes the current chat (copilot replays it),
 * or starts a new session if that resume fails. The budget stops a crash loop.
 */
function recover(state: CopilotState): void {
  if (state === "ready") {
    if (recovering) add("msg notice", t("recovered"));
    recovering = false;
  } else if (state === "idle" && !currentChat) {
    void startSession();
  } else if (state === "idle" || state === "exited") {
    if (recoveryBudget.take(Date.now())) void startSession(currentChat, true);
  } else if (state === "error" && recovering) {
    recovering = false;
    if (recoveryBudget.take(Date.now())) void startSession(undefined, true);
  }
}

function onHub(msg: HubToExt): void {
  switch (msg.type) {
    case "status":
      showBanner(null);
      copilotStatus = { state: msg.copilot, message: msg.message };
      renderCopilotStatus();
      ready = msg.copilot === "ready";
      // The service worker drops its history on session.start: mirror that in every open panel.
      if (msg.copilot === "starting") clearTranscript();
      recover(msg.copilot);
      if (ready && pendingRun) runFromMenu(pendingRun);
      if (!ready) setBusy(false);
      if (msg.copilot === "error" || msg.copilot === "exited") setBot("sad");
      else if (botState() === "sad") setBot("idle");
      refreshComposer();
      break;
    case "session.info":
      currentChat = msg.sessionId;
      renderChats();
      break;
    case "models":
      models = msg.available;
      modelEl.replaceChildren(
        ...msg.available.map((m) => {
          const o = document.createElement("option");
          o.value = m.id;
          o.textContent = m.name;
          if (m.description) o.title = m.description;
          return o;
        }),
      );
      modelEl.value = msg.current;
      modelEl.hidden = msg.available.length === 0;
      break;
    case "session.update":
      renderUpdate(describeUpdate(msg.update));
      break;
    case "commands":
      copilotCommands = msg.commands;
      renderSlash();
      break;
    case "prompt.done":
      stepsEl = undefined;
      endAgent();
      setBusy(false);
      if (msg.stopReason !== "end_turn") offerRetry(add("msg notice", t("interrupted", { reason: msg.stopReason })));
      else {
        setBot("happy", 1600);
        offerRetry([...messagesEl.querySelectorAll(".msg.agent")].at(-1));
      }
      break;
    case "prompt.error":
      endAgent();
      setBusy(false);
      offerRetry(add("msg notice error", t("error", { message: msg.message })));
      setBot("sad", 2500);
      break;
  }
}

function addCard(id: string, description: string, buttons: { label: string; onClick: () => void }[]): void {
  if (cards.has(id)) return;
  const card = document.createElement("div");
  card.className = "card";
  const p = document.createElement("div");
  p.className = "text";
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
  const card = cards.get(id);
  cards.delete(id);
  if (card) void removeAnimated(card);
}

/** Lets the element play its `.leaving` exit animation (if any) before it leaves the DOM. */
async function removeAnimated(el: HTMLElement): Promise<void> {
  // Out of reach while it fades: its buttons must not take a second click or focus.
  el.inert = true;
  el.classList.add("leaving");
  const animations = el.getAnimations?.() ?? [];
  if (animations.length) await Promise.race([Promise.allSettled(animations.map((a) => a.finished)), new Promise((r) => setTimeout(r, 500))]);
  el.remove();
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
  p.postMessage({ type: "motion", reduce: reducedMotion.matches } satisfies PanelToSw);
}

/** The service worker went away (idle timeout, crash, update): reset and reconnect. */
function onDisconnect(p: chrome.runtime.Port): void {
  void chrome.runtime.lastError;
  if (p !== port || !portAlive) return;
  portAlive = false;
  ready = false;
  pickEl.setAttribute("aria-pressed", "false");
  resolvePageContext({ error: t("page.lost") });
  // The new service worker replays its own history and pending requests on connect.
  clearTranscript();
  for (const id of [...cards.keys()]) removeCard(id);
  showBanner(null);
  hostMismatch = undefined;
  renderHostWarning();
  copilotStatus = undefined;
  setStatus(t("status.swLost"), "error");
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
    add("msg notice error", t("notSent", { error: e instanceof Error ? e.message : String(e) }));
    return false;
  }
}

function onMessage(m: SwToPanel): void {
  switch (m.type) {
    case "hub":
      onHub(m.msg);
      break;
    case "host.mismatch":
      hostMismatch = { host: m.host, ext: m.ext };
      renderHostWarning();
      break;
    case "hub.disconnected":
      // Pending cards are removed by the request.resolved messages the service worker sends first.
      hostMismatch = undefined;
      renderHostWarning();
      ready = false;
      copilotStatus = undefined;
      setStatus(t(m.retryMs ? "status.hostRetry" : "status.hostLost"), "error");
      setBusy(false);
      showBanner(t("hostBanner", { message: m.message }), true);
      break;
    case "user.prompt": {
      endAgent();
      stepsEl = undefined;
      const bubble = add("msg user");
      if (m.text) {
        userTextEl(bubble).textContent = m.text;
        bubble.append(editButton(bubble));
      }
      dropRetry();
      for (const img of m.images ?? []) addUserImage(bubble, img);
      setBusy(true);
      break;
    }
    case "confirm": {
      const reply = (choice: ConfirmChoice) => post({ type: "confirm.reply", id: m.id, choice });
      const buttons = [{ label: t("allow"), onClick: () => reply("allow") }];
      if (m.canAllowTurn) buttons.push({ label: t("allowTurn"), onClick: () => reply("turn") });
      if (m.canAlwaysAllow) buttons.push({ label: t("allowAlways"), onClick: () => reply("always") });
      buttons.push({ label: t("deny"), onClick: () => reply("deny") });
      addCard(m.id, `🌐 ${m.description}`, buttons);
      break;
    }
    case "permission":
      addCard(m.id, `🔐 ${m.title}`, [
        ...m.options.map((o) => ({ label: o.name, onClick: () => post({ type: "permission.reply", id: m.id, requestId: m.requestId, optionId: o.optionId }) })),
        { label: t("cancel"), onClick: () => post({ type: "permission.reply", id: m.id, requestId: m.requestId, optionId: null }) },
      ]);
      break;
    case "question": {
      if (cards.has(m.id)) break;
      const card = questionCard(m.id, m.question, (answer) => {
        removeCard(m.id);
        post({ type: "question.reply", id: m.id, answer });
        add("msg notice", `❓ ${m.question.message} → ${answerText(m.question, answer)}`);
      });
      cards.set(m.id, card);
      requestsEl.append(card);
      break;
    }
    case "request.resolved":
      removeCard(m.id);
      break;
    case "tool.activity":
      endAgent();
      if (m.status !== "running" && m.step) addStep(m.status, m.step, m.detail);
      pill(add("activity"), `🌐 ${m.name}${m.detail ? ` (${m.detail})` : ""}`, m.status);
      if (m.status === "running") setActivity(`${overlayView(m.name, {})?.label ?? t("activity.page")}…`);
      refreshComposer();
      break;
    case "page.context.result":
      resolvePageContext(m);
      break;
    case "composer.insert":
      insertQuote(m.text);
      break;
    case "selection.add":
      addSnippet(m.selection);
      inputEl.focus();
      break;
    case "composer.run":
      runFromMenu(m);
      break;
    case "notice":
      add("msg notice", m.text);
      break;
    case "pick.result":
      pickEl.setAttribute("aria-pressed", "false");
      if (m.element) onPicked(m.element);
      else if (m.error) add("msg notice error", t("error", { message: m.error }));
      break;
  }
}

function requestPageContext(tabId?: number): Promise<{ context?: PageContext; error?: string }> {
  return new Promise((resolve) => {
    pageContextResolver = resolve;
    post(tabId === undefined ? { type: "page.context" } : { type: "page.context", tabId });
  });
}

/** Inline text: a resource block becomes a temp file that Copilot would read with shell tools. */
const pageBlock = (page: PageContext): PromptBlock => ({
  type: "text",
  text: `${pageMarker()}\n${t("page.title")}: ${page.title}\nURL: ${page.url}\n\n${page.text}`,
});

/** Fills {{url}}, {{title}}, {{selection}} and {{date}}; undefined (with a notice) if the page cannot be read. */
async function withVariables(text: string): Promise<string | undefined> {
  const values: Record<string, string> = { date: new Date().toLocaleDateString(getLang()) };
  if (needsPage(text)) {
    const r = await requestPageContext();
    if (!r.context) {
      add("msg notice error", t("page.attachFailed", { error: String(r.error) }));
      return undefined;
    }
    Object.assign(values, { url: r.context.url, title: r.context.title, selection: r.context.selection ?? "" });
  }
  return fillVariables(text, values);
}

/** The custom instructions this prompt still has to carry, for the site the user is looking at. */
async function instructionsToSend(): Promise<{ text: string; keys: string[] } | undefined> {
  if (!instructions.global.trim() && instructions.sites.length === 0) return undefined;
  const [tab] = (await chrome.tabs?.query({ active: true, lastFocusedWindow: true }).catch(() => [])) ?? [];
  return dueInstructions(instructions, hostOf(tab?.url), sentInstructions);
}

async function submit(): Promise<void> {
  const typed = inputEl.value.trim();
  if (ready && (modelCommand(typed) || askForText(typed))) return;
  const command = isCopilotCommand(typed, savedPrompts, copilotCommands);
  const expanded = command ? typed : expandSlash(typed, savedPrompts);
  // A Copilot command goes alone: no images, page or title request, which would turn it into a normal prompt.
  const images = command ? [] : pendingImages;
  const tabs = command ? [] : mentions;
  const selections = command ? [] : snippets;
  if ((!expanded && images.length === 0 && tabs.length === 0 && selections.length === 0) || !ready || busy || submitting) return;
  submitting = true;
  refreshComposer();
  try {
    // Only saved prompts have variables: braces the user types stay as typed.
    const text = expanded === typed ? typed : await withVariables(expanded);
    if (text === undefined) return;
    // The user's words (if any) come first: the service worker shows the first block as the prompt.
    const first = text || (images.length ? "" : t(selections.length ? "selection.prompt" : "mention.prompt"));
    const blocks: PromptBlock[] = first ? [{ type: "text", text: first }] : [];
    for (const img of images) blocks.push({ type: "image", ...img });
    if (attachEl.checked && !command) {
      const r = await requestPageContext();
      if (r.context) blocks.push(pageBlock(r.context));
      else add("msg notice error", t("page.attachFailed", { error: String(r.error) }));
    }
    for (const s of selections) blocks.push({ type: "text", text: selectionBlock(s.url, quote(s.text)) });
    for (const tab of tabs) {
      const r = await requestPageContext(tab.id);
      if (r.context) blocks.push(pageBlock(r.context));
      else add("msg notice error", t("page.attachFailed", { error: `${tab.title}: ${String(r.error)}` }));
    }
    const due = command ? undefined : await instructionsToSend();
    if (due) blocks.push({ type: "text", text: instructionsBlock(due.text) });
    // Until the model names the chat, ask it for a title (hidden from the answer by splitTitle).
    if (!command && !chats.find((c) => c.id === currentChat)?.named) blocks.push({ type: "text", text: titleRequest() });
    // The service worker may have restarted while the page context was being read.
    if (!ready) return;
    if (post({ type: "hub", msg: { type: "prompt", blocks } })) {
      lastBlocks = blocks;
      for (const key of due?.keys ?? []) sentInstructions.add(key);
      if (typed) rememberPrompt(typed);
      // Copilot renames its session: the chat in the panel follows.
      const renamed = command ? /^\/(?:session\s+)?rename\s+(.+)$/.exec(typed)?.[1] : undefined;
      if (renamed) onTitle(renamed);
      inputEl.value = "";
      renderSlash();
      pendingImages = pendingImages.filter((p) => !images.includes(p));
      renderThumbs();
      mentions = mentions.filter((m) => !tabs.includes(m));
      snippets = snippets.filter((s) => !selections.includes(s));
      renderMentions();
    }
  } finally {
    submitting = false;
    refreshComposer();
  }
}

/** Sends a context menu action, or leaves it in the composer if the user is already writing there. */
function runFromMenu(m: Extract<SwToPanel, { type: "composer.run" }>): void {
  if (!ready) {
    pendingRun = m;
    return;
  }
  pendingRun = undefined;
  const text = m.prompt;
  if (m.selection) addSnippet(m.selection);
  if (m.tab) addMention(m.tab.id, m.tab.title);
  const draftInProgress = inputEl.value.trim() !== "";
  inputEl.value = draftInProgress ? `${text}\n\n${inputEl.value}` : text;
  recall = -1;
  inputEl.focus();
  if (!draftInProgress && !busy) composerEl.requestSubmit();
}

function onPicked(element: { selector: string; text: string; html: string }): void {
  insertQuote([t("pick.quote"), `${t("pick.selector")}: ${element.selector}`, `${t("pick.text")}: ${element.text}`, `HTML: ${element.html}`].join("\n"));
}

inputEl.addEventListener("input", () => {
  menuDismissed = false;
  renderSlash();
  void renderTabMenu();
});
chatSearchEl.oninput = () => renderChats();
const savePromptFormEl = $<HTMLFormElement>("chat-prompt-form");
const savePromptNameEl = $<HTMLInputElement>("chat-prompt-name");
$("chat-prompt").onclick = () => {
  savePromptFormEl.hidden = !savePromptFormEl.hidden;
  if (!savePromptFormEl.hidden) savePromptNameEl.focus();
};
/** What the user asked in this chat becomes one saved prompt, to run the flow again with /name. */
savePromptFormEl.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = savePromptNameEl.value.trim().replace(/^\//, "");
  const asked = [...messagesEl.querySelectorAll(".msg.user .msg-text")].map((el) => el.textContent?.trim() ?? "").filter(Boolean);
  const valid = isValidName(name) && asked.length > 0;
  savePromptNameEl.setAttribute("aria-invalid", String(!valid));
  savePromptNameEl.title = valid ? "" : t(asked.length ? "prompts.badName" : "prompts.emptyChat");
  if (!valid) return;
  const text = asked.length === 1 ? asked[0]! : asked.map((a, i) => `${i + 1}. ${a}`).join("\n");
  savedPrompts = savePrompt(savedPrompts, name, text);
  void chrome.storage.local.set({ savedPrompts }).catch(() => {});
  savePromptNameEl.value = "";
  savePromptFormEl.hidden = true;
  renderSlash();
  renderWelcomePrompts();
  add("msg notice", t("prompts.saved", { name }));
});
pickEl.onclick = () => {
  pickEl.setAttribute("aria-pressed", "true");
  post({ type: "pick" });
};
$("chat-export").onclick = () => {
  const title = chatTitleEl.textContent || "Copilot";
  download(fileName(title, "md"), transcript(messagesEl, title, t("export.you")), "text/markdown");
};
/** Esc stops the answer (unless it just closed a menu or a popup), Alt+N starts a new session. */
document.addEventListener("keydown", (e) => {
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyN") {
    e.preventDefault();
    void startSession();
    return;
  }
  if (e.defaultPrevented || e.key !== "Escape" || !busy || isOverlayOpen()) return;
  e.preventDefault();
  post({ type: "hub", msg: { type: "cancel" } });
});
composerEl.addEventListener("submit", (e) => {
  e.preventDefault();
  void submit();
});
inputEl.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length === 0) return;
  // Keep the text when the clipboard carries both (e.g. a copied spreadsheet range).
  if (!e.clipboardData?.getData?.("text/plain")) e.preventDefault();
  void addImages(files);
});
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
composerEl.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  composerEl.classList.add("dragging");
});
composerEl.addEventListener("dragleave", () => composerEl.classList.remove("dragging"));
composerEl.addEventListener("drop", (e) => {
  composerEl.classList.remove("dragging");
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length === 0) return;
  e.preventDefault();
  void addImages(files);
});
$("add-image").onclick = () => imageFileEl.click();
imageFileEl.onchange = () => {
  void addImages([...(imageFileEl.files ?? [])]);
  imageFileEl.value = "";
};
inputEl.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (menuKey(e)) {
    e.preventDefault();
    return;
  }
  if (recallPrompt(e)) {
    e.preventDefault();
    return;
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    composerEl.requestSubmit();
  }
});
for (const chip of chipEls) {
  chip.onclick = () => {
    inputEl.value = chip.dataset.prompt ?? "";
    if (chip.hasAttribute("data-attach")) attachEl.checked = true;
    composerEl.requestSubmit();
  };
}
stopEl.onclick = () => void post({ type: "hub", msg: { type: "cancel" } });
$("new-session").onclick = () => void startSession();
bannerRetryEl.onclick = () => post({ type: "hub.retry" });
const allDialogEl = $<HTMLDialogElement>("all-dialog");
const savePermMode = (mode: Mode) => chrome.storage.local.set({ perm: { ...perm, mode } });
modeEl.onchange = (e) => {
  const mode = (e.target as HTMLInputElement).value as Mode;
  if (mode !== "all") return void savePermMode(mode);
  // Approve-everything needs an explicit confirmation: until then the selector shows the current mode.
  setMode(perm.mode);
  allDialogEl.showModal();
};
$("all-confirm").onclick = () => {
  allDialogEl.close();
  void savePermMode("all");
};
$("all-cancel").onclick = () => allDialogEl.close();
$("all-off").onclick = () => void savePermMode("ask");
modelEl.onchange = switchModel;
renderSwatches(themesEl);
setTheme(theme);
schemeEl.onchange = () => saveTheme({ ...theme, scheme: schemeEl.value as Scheme });
themesEl.onchange = (e) => saveTheme({ ...theme, preset: (e.target as HTMLInputElement).value });
debugEl.onchange = () => chrome.storage.local.set({ debug: debugEl.checked });
selectionEl.checked = true;
selectionEl.onchange = () => chrome.storage.local.set({ selectionButton: selectionEl.checked });
$("open-settings").onclick = () => {
  ($("settings") as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
  void chrome.runtime.openOptionsPage();
};

connect();

chrome.storage.onChanged.addListener((changes) => {
  if (changes.lang) applyLang(resolveLang(changes.lang.newValue));
  if (changes.debug) setDebug(changes.debug.newValue === true);
  if (changes.theme) setTheme({ ...DEFAULT_THEME, ...(changes.theme.newValue as Partial<ThemeSettings> | undefined) });
  if (changes.chats) {
    chats = (changes.chats.newValue as ChatEntry[] | undefined) ?? [];
    renderChats();
  }
  if (changes.instructions) instructions = (changes.instructions.newValue as Instructions | undefined) ?? NO_INSTRUCTIONS;
  if (changes.cwd) cwd = (changes.cwd.newValue as string | undefined) ?? "";
  if (changes.selectionButton) selectionEl.checked = changes.selectionButton.newValue !== false;
  if (changes.savedPrompts) {
    savedPrompts = (changes.savedPrompts.newValue as SavedPrompt[] | undefined) ?? [];
    renderSlash();
    renderWelcomePrompts();
  }
  if (changes.perm?.newValue) {
    perm = changes.perm.newValue as PermissionState;
    setMode(perm.mode);
  }
});
