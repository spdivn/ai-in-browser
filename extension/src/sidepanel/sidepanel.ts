import type { AgentMode, CopilotSession, CopilotState, HubToExt, ImageData, ModelInfo, PromptBlock } from "../../../shared/protocol";
import { DEFAULT_PERMISSIONS, hostOf, isExcluded, type Mode, type PermissionState } from "../background/permissions";
import type { ConfirmChoice, PageContext, PanelToSw, PickedFile, Selection, StepTarget, SwToPanel } from "../messages";
import { renderMarkdown } from "./markdown";
import { mentionAt, pushHistory, quote } from "./composer";
import { NO_INSTRUCTIONS, dueInstructions, type Instructions } from "./instructions";
import { renderSwatches } from "./swatches";
import { expandSlash, fillVariables, isValidName, needsPage, savePrompt, type SavedPrompt } from "./saved-prompts";
import { answerText, questionCard } from "./question-card";
import { argChoices, argEntries, isCopilotCommand, menuEntries, missingArgument, tabEntries, type MenuEntry } from "./command-menu";
import type { CommandInfo } from "../../../shared/commands";
import { overlayView } from "../background/overlay-labels";
import { describeUpdate, elementBlock, instructionsBlock, pageMarker, selectionBlock, titleRequest, splitTitle, stripPage, type UpdateView } from "./updates";
import { renameChat, searchChats, togglePin, type ChatEntry } from "../chats";
import { download, fileName } from "./download";
import { transcript } from "./transcript";
import { MAX_IMAGES, dataUrl, readImage } from "./images";
import { RecoveryBudget } from "./recovery";
import { fieldError, undoToast } from "./feedback";
import { icon, toolIcon } from "./icons";
import { issuePrompt } from "./bug-issue";
import { casePrompt, caseResult, suiteReport, type CheckResult, type QaResult, type QaSuite } from "./qa-suite";
import { profileValues, type Profile } from "./profiles";
import { botState, setBot } from "./robot";
import { getLang, localize, resolveLang, setLang, t, type Key, type Lang } from "../i18n";
import { DEFAULT_THEME, applyTheme, type Scheme, type ThemeSettings } from "./theme";

/** The page element with this id. */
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
const effortEl = $<HTMLSelectElement>("effort");
const agentModeEl = $<HTMLSelectElement>("agent-mode");
const browserOnlyEl = $<HTMLInputElement>("browser-only");
const sessionsEl = $<HTMLDetailsElement>("sessions");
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
/** Page text attached to the next prompt, or an element picked on the page (`text` is then its visible text). */
type Snippet = Selection & { element?: { selector: string; html: string; label: string } };
let snippets: Snippet[] = [];
/** A context menu action waiting for Copilot to be ready. */
let pendingRun: Extract<SwToPanel, { type: "composer.run" }> | undefined;
const mentionsEl = $("mentions");
const pickEl = $<HTMLButtonElement>("pick");
/** The blocks of the last prompt sent from this panel, for "regenerate". */
let lastBlocks: PromptBlock[] | undefined;
const selectionEl = $<HTMLInputElement>("selection-button");
/** A notice to show once the session restarted by `/folder` is ready. */
let afterRestart = "";
/** The folder the user opened with `/folder`, which Copilot may read (storage key `folder`). */
let folder = "";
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

/** Shows the chosen permission mode in the selector and its warnings. */
function setMode(mode: Mode): void {
  for (const r of modeEl.querySelectorAll<HTMLInputElement>("input[name=mode]")) r.checked = r.value === mode;
  $("all-warning").hidden = mode !== "all";
  document.body.dataset.mode = mode;
  renderModeNote();
}

/** One sentence under the composer border color: what the current mode lets Copilot do. */
function renderModeNote(): void {
  const mode = document.body.dataset.mode as Mode | undefined;
  if (mode) $("mode-note").title = $("mode-note").textContent = t(`mode.${mode}.title`);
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
const runningPills = new Map<string, HTMLElement>();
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
  .get(["perm", "folder", "debug", "chats", "theme", "lang", "promptHistory", "savedPrompts", "instructions", "selectionButton"])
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
    folder = (r.folder as string | undefined) ?? "";
    setDebug(r.debug === true);
  })
  .catch(() => {});

/** Whether a dialog or popover is open, so that shortcuts leave the keyboard to it. */
function isOverlayOpen(): boolean {
  if (document.querySelector("dialog[open]")) return true;
  try {
    return !!document.querySelector(":popover-open");
  } catch {
    return false; // environments without the popover API
  }
}

const toEndEl = $<HTMLButtonElement>("to-end");
/** The chat follows new content only while the user is at the bottom. */
let stick = true;
let lastScrollTop = 0;

/** Keeps the chat scrolled to the bottom unless the user scrolled up. */
function scrollToEnd(force = false): void {
  if (force) stick = true;
  toEndEl.hidden = stick;
  if (stick) chatEl.scrollTop = chatEl.scrollHeight;
}

chatEl.addEventListener("scroll", () => {
  const top = chatEl.scrollTop;
  if (chatEl.scrollHeight - top - chatEl.clientHeight < 40) stick = true;
  // Only the user scrolls upwards: our own smooth scroll goes down.
  else if (top < lastScrollTop) stick = false;
  lastScrollTop = top;
  if (stick) toEndEl.hidden = true;
});
toEndEl.onclick = () => scrollToEnd(true);

/** Appends a message element to the chat. */
function add(cls: string, text = ""): HTMLElement {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  messagesEl.append(el);
  chatEl.classList.add("has-messages");
  scrollToEnd();
  return el;
}

/** The element holding a user bubble's text, created on first use. */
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

/** Draws the thumbnails of the attached images. */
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

/** Attaches image files to the next prompt, up to the limit. */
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

/** Closes the answer being streamed, so that the next text starts a new bubble. */
const endAgent = () => {
  agentEl = null;
  agentText = "";
  answerTitle = undefined;
  userEl = null;
  userText = "";
};

/** Enables or disables the composer's controls according to the current state. */
function refreshComposer(): void {
  sendEl.disabled = !ready || busy || submitting;
  stopEl.hidden = !busy;
  sendEl.hidden = busy;
  for (const c of document.querySelectorAll<HTMLButtonElement>(".chip")) c.disabled = sendEl.disabled;
  thinkingEl.hidden = !busy || agentEl !== null || cards.size > 0;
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

const STEP_ICON: Record<string, string> = { running: "▶", done: "✔", denied: "⛔", error: "✖" };
/** The collapsible list of what Copilot did in the browser during the current answer. */
let stepsEl: HTMLDetailsElement | undefined;

/** The step being done now is shown at once, and replaced by its outcome. */
function addStep(name: string, status: string, text: string, detail: string | undefined, target?: StepTarget): void {
  if (!stepsEl?.isConnected) {
    stepsEl = document.createElement("details");
    stepsEl.className = "steps";
    stepsEl.append(document.createElement("summary"), document.createElement("ol"));
    messagesEl.append(stepsEl);
    chatEl.classList.add("has-messages");
  }
  const li = document.createElement("li");
  li.dataset.status = status;
  li.dataset.name = name;
  const row = document.createElement(target ? "button" : "span");
  row.className = "step-row";
  row.append(icon(toolIcon(name)), `${STEP_ICON[status] ?? ""} ${text}`);
  if (target) {
    const button = row as HTMLButtonElement;
    button.type = "button";
    button.title = t("step.show");
    button.onclick = () => void post({ type: "highlight", target });
  }
  li.append(row);
  if (detail) li.title = detail;
  const running = stepsEl.querySelector(`li[data-status="running"][data-name="${CSS.escape(name)}"]`);
  if (running && status !== "running") running.replaceWith(li);
  else stepsEl.querySelector("ol")!.append(li);
  renderStepsSummary(stepsEl);
  scrollToEnd();
}

/** Writes the one-line summary of the browser steps of an answer. */
function renderStepsSummary(el: HTMLDetailsElement): void {
  const items = el.querySelectorAll("li");
  const last = items[items.length - 1]?.textContent ?? "";
  el.querySelector("summary")!.textContent = t("steps", { n: items.length, last });
}

/** A step cut short (stop, crash) never gets an outcome: drop its row. */
function dropRunningSteps(): void {
  for (const li of stepsEl?.querySelectorAll('li[data-status="running"]') ?? []) li.remove();
  if (!stepsEl) return;
  if (stepsEl.querySelector("li")) renderStepsSummary(stepsEl);
  else stepsEl.remove();
}

/** Shows or hides the technical details. */
function setDebug(on: boolean): void {
  debugEl.checked = on;
  document.body.classList.toggle("debug", on);
}

/** Applies a theme and reflects it in the controls. */
function setTheme(t: ThemeSettings): void {
  theme = t;
  applyTheme(document.documentElement, t);
  schemeEl.value = t.scheme;
  for (const r of themesEl.querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === t.preset;
  themesEl.hidden = !!t.contrast;
}

/** Applies a theme with a cross-fade and stores it. */
function saveTheme(t: ThemeSettings): void {
  // A cross-fade between the old and new colors.
  if (document.startViewTransition && !reducedMotion.matches) document.startViewTransition(() => setTheme(t));
  else setTheme(t);
  void chrome.storage.local.set({ theme: t });
}

/** Switches the panel between waiting for the user and Copilot working. */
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

/** Shows the current chat's title in the header. */
function renderHeader(): void {
  const title = chats.find((c) => c.id === currentChat)?.title ?? "Copilot";
  chatTitleEl.textContent = title;
  chatTitleEl.title = title;
}

/** Renames the current chat after the title Copilot proposed. */
function onTitle(title: string): void {
  if (!currentChat || !title) return;
  chats = renameChat(chats, currentChat, title);
  renderChats();
  post({ type: "chat.title", title });
}

/** What the header would say if nothing was waiting for the user. */
let statusNow: [string, string] = ["", ""];

/** Writes the status line; a pending confirmation takes precedence. */
function setStatus(text: string, cls: string): void {
  statusNow = [text, cls];
  const waiting = cards.size > 0 && cls !== "error" && cls !== "exited";
  statusEl.textContent = waiting ? t("status.waiting") : text;
  statusEl.className = `status ${waiting ? "waiting" : cls}`;
}

/** Header, robot and thinking line follow the cards: with one open it is the user's turn. */
function refreshWaiting(): void {
  if (cards.size > 0) setBot("asking");
  else if (botState() === "asking") setBot(busy ? "thinking" : "idle");
  setStatus(...statusNow);
  refreshComposer();
}

/** Shows Copilot's state when no answer is running. */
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
  void renderContext();
  renderModeNote();
  renderSuites();
  setStatus(...statusNow);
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

/** Warns when the installed host is from another version. */
function renderHostWarning(): void {
  hostWarningEl.hidden = !hostMismatch;
  hostWarningEl.textContent = hostMismatch ? t("hostMismatch", { host: hostMismatch.host ?? t("hostMismatch.old"), ext: hostMismatch.ext }) : "";
}

/** Shows or hides the banner, optionally with a retry button. */
function showBanner(text: string | null, retry = false): void {
  bannerEl.hidden = !text;
  bannerTextEl.textContent = text ?? "";
  bannerRetryEl.hidden = !retry;
}

/** Empties the chat for a new session. */
function clearTranscript(): void {
  messagesEl.replaceChildren();
  chatEl.classList.remove("has-messages");
  // A new session ends the suite that was running in the old one.
  running = undefined;
  toolEls.clear();
  runningPills.clear();
  stepsEl = undefined;
  $("announce").textContent = "";
  stick = true;
  toEndEl.hidden = true;
  lastBlocks = undefined;
  sentInstructions = new Set();
  endAgent();
  setBusy(false);
}

/** Draws one piece of Copilot's streamed update. */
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

/** Removes the retry buttons of earlier errors. */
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

/** Renders a finished piece of the answer as markdown, with copy buttons. */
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

/** Remembers a sent prompt for recall with the arrow keys. */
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
    menu = menuDismissed ? [] : menuEntries(value, savedPrompts, menuCommands());
    const missing = value.endsWith(" ") ? missingArgument(value, savedPrompts, menuCommands()) : undefined;
    if (!menuDismissed && missing) menu = [{ kind: "hint", name: value.trim(), detail: t(`menu.type.${missing}`) }];
    else if (!menuDismissed && menu.length === 0) menu = argEntries(value, savedPrompts, menuCommands(), models);
    menuIndex = Math.max(
      0,
      menu.findIndex((e) => e.command === "model" && e.arg === modelEl.value),
    );
  }
  const open = menu.length > 0;
  const tabList = menu.some((e) => e.kind === "tab") || menu[0]?.name === t("menu.noTabs");
  slashListEl.setAttribute("aria-label", t(tabList ? "menu.tabs" : "menu.aria"));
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

/** Draws the chips of mentioned tabs and attached selections. */
function renderMentions(): void {
  mentionsEl.hidden = mentions.length === 0 && snippets.length === 0;
  const chips = snippets.map((s) => {
    const li = document.createElement("li");
    li.className = "snippet";
    li.title = s.element ? s.element.label : `${s.title}\n${s.text.slice(0, 600)}`;
    const text = document.createElement("span");
    text.textContent = s.element ? `⌖ ${s.element.label}` : `❝ ${s.text.replace(/\s+/g, " ").slice(0, 80)}`;
    const rm = chatButton("mention-del", "✕", t(s.element ? "pick.remove" : "selection.remove"), () => {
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

/** Attaches a tab mentioned with @ to the next prompt. */
function addMention(id: number, title: string): void {
  if (mentions.some((m) => m.id === id)) return;
  if (mentions.length >= MAX_MENTIONS) {
    add("msg notice error", t("mention.max", { n: MAX_MENTIONS }));
    return;
  }
  mentions = [...mentions, { id, title }];
  renderMentions();
}

/** Attaches selected page text, or a picked element, to the next prompt. */
function addSnippet(selection: Snippet): void {
  /** Whether an attachment is already this one: elements by selector, text by content and page. */
  const same = (s: Snippet) =>
    selection.element ? s.element?.selector === selection.element.selector : !s.element && s.text === selection.text && s.url === selection.url;
  if (snippets.some(same)) return;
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
  if (menu.length === 0) menu = [{ kind: "hint", name: t("menu.noTabs"), detail: "" }];
  menuIndex = 0;
  renderSlash(false);
}

/** Fills the composer from the chosen menu entry. */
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

/** Asks Copilot to use the selected model and remembers it. */
function switchModel(): void {
  post({ type: "hub", msg: { type: "model.set", modelId: modelEl.value } });
  void chrome.storage.local.set({ model: modelEl.value });
}

/** Copilot's commands plus the panel's own `/folder`, as the command menu offers them. */
function menuCommands(): CommandInfo[] {
  const own: CommandInfo = { name: "folder", description: t("folder.command"), hint: "<path> | off" };
  return [...copilotCommands.filter((c) => c.name !== own.name), own];
}

/** `/folder <path>` opens a local folder Copilot may read, `/folder off` closes it, `/folder` alone says which is open. */
function folderCommand(typed: string): boolean {
  const match = /^\/folder(?:\s+(.*))?$/.exec(typed);
  if (!match || savedPrompts.some((p) => p.name === "folder")) return false;
  const arg = match[1]?.trim() ?? "";
  inputEl.value = "";
  renderSlash();
  if (!arg) {
    add("msg notice", openFolder ? t("folder.current", { path: openFolder }) : t("folder.none"));
    return true;
  }
  rememberPrompt(typed);
  if (arg.toLowerCase() === "off") closeFolder();
  else {
    afterRestart = t("folder.opening", { path: arg });
    folder = arg;
    void chrome.storage.local.set({ folder }).catch(() => {});
    restart();
  }
  return true;
}

/** Closes the open folder: Copilot restarts without access to local files. */
function closeFolder(): void {
  if (!folder && !openFolder) return;
  afterRestart = t("folder.closed");
  folder = "";
  void chrome.storage.local.remove("folder").catch(() => {});
  restart();
}

/** Leaves a command that needs a text in the composer, saying which, instead of sending it to fail. */
function askForText(typed: string): boolean {
  if (!missingArgument(typed, savedPrompts, menuCommands())) return false;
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
    const opens = argChoices(entry.name, menuCommands(), models).length > 0 || missingArgument(inputEl.value, savedPrompts, menuCommands());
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
      chip.append(icon("star"), `/${p.name}`);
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
  const { browserOnly } = await chrome.storage.local.get("browserOnly").catch(() => ({}) as { browserOnly?: unknown });
  const { contextTier, agent } = await chrome.storage.local.get(["contextTier", "agent"]).catch(() => ({}) as { contextTier?: unknown; agent?: unknown });
  const { model, effort } = await chrome.storage.local.get(["model", "effort"]).catch(() => ({}) as { model?: unknown; effort?: unknown });
  // The hub reports a folder only when one is asked for.
  if (!folder) renderFolder(undefined);
  post({
    type: "hub",
    msg: {
      type: "session.start",
      ...(folder ? { folder } : {}),
      ...(typeof model === "string" && model ? { model } : {}),
      ...(typeof effort === "string" && effort ? { effort } : {}),
      ...(resumeId ? { resumeId } : {}),
      ...(browserOnly === true ? { browserOnly: true } : {}),
      ...(contextTier === "default" || contextTier === "long_context" ? { contextTier } : {}),
      ...(typeof agent === "string" && agent ? { agent } : {}),
    },
  });
}

/** The date formatter for chat entries in a language. */
const dateFormat = (lang: Lang) =>
  new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "it-IT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
let DATE_FMT = dateFormat("it");

/** Saves and redraws the recent chats. */
const storeChats = (list: ChatEntry[]) => {
  chats = list;
  renderChats();
  void chrome.storage.local.set({ chats }).catch(() => {});
};

/** A small icon button of a chat entry. */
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
  /** Ends the renaming of a chat, saving or discarding the new name. */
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

/** Draws the recent chats that match the search. */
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
      const pin = chatButton("chat-pin", "", t(c.pinned ? "history.unpin" : "history.pin"), () => storeChats(togglePin(chats, c.id)));
      pin.append(icon("pin"));
      pin.setAttribute("aria-pressed", String(!!c.pinned));
      const rename = chatButton("chat-edit", "✎", t("history.rename"), () => {
        renaming = c.id;
        renderChats();
        chatListEl.querySelector<HTMLInputElement>(".chat-rename")?.select();
      });
      const del = chatButton("chat-del", "✕", t("history.remove"), () => {
        void chrome.storage.local.set({ chats: chats.filter((x) => x.id !== c.id) });
        undoToast(historyEl, t("undo.chat"), () => {
          const restored = [...chats.filter((x) => x.id !== c.id), c].sort((a, b) => b.updatedAt - a.updatedAt);
          void chrome.storage.local.set({ chats: restored });
        });
      });
      del.setAttribute("aria-label", t("remove.named", { name: c.title }));
      li.append(open, pin, rename, del);
      return li;
    }),
  );
}

const usageEl = $<HTMLButtonElement>("usage");
const contextTierEl = $<HTMLSelectElement>("context-tier");
const agentEl2 = $<HTMLSelectElement>("agent");
const COMPACT_AT = 80;
/** Short form of a token count. */
const tokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** How full the model's context is, as the CLI's /context counts it. */
function renderUsage(used: number, size: number): void {
  const percent = Math.min(100, Math.round((used / size) * 100));
  usageEl.hidden = false;
  usageEl.dataset.level = percent >= 90 ? "full" : percent >= 70 ? "high" : "ok";
  $("usage-fill").style.width = `${Math.max(2, percent)}%`;
  $("usage-text").textContent = `${tokens(used)} / ${tokens(size)} · ${percent}%`;
  usageEl.title = t("usage.title", { percent });
  usageEl.setAttribute("aria-label", usageEl.title);
  // Suggested while there is still room to summarize in.
  $("compact-hint").hidden = percent < COMPACT_AT;
  $("compact-hint").textContent = t("compact.hint", { percent });
  $("usage-detail").textContent = t("usage.detail", { used: used.toLocaleString(getLang()), size: size.toLocaleString(getLang()), percent });
}

/** Fills the agent selector, keeping the chosen one. */
function renderAgents(list: string[]): void {
  const chosen = agentEl2.dataset.chosen ?? "";
  const none = agentEl2.options[0]!;
  agentEl2.replaceChildren(
    none,
    ...[...new Set([...list, ...(chosen ? [chosen] : [])])].map((name) => {
      const o = document.createElement("option");
      o.value = name;
      o.textContent = name;
      return o;
    }),
  );
  agentEl2.value = chosen;
}

/** Copilot takes these only when it starts: restart it, keeping a chat that has something in it. */
function restart(): void {
  void startSession(messagesEl.querySelector(".msg.user") ? currentChat : undefined);
}

const folderChipEl = $<HTMLButtonElement>("folder-chip");
/** The folder the running session can read, as the hub reported it. */
let openFolder: string | undefined;

/** Shows the open folder as a chip in the composer; clicking it closes the folder. */
function renderFolder(path: string | undefined): void {
  openFolder = path;
  folderChipEl.hidden = !path;
  folderChipEl.textContent = path ? `📁 ${path.split(/[\\/]/).filter(Boolean).pop() ?? path} ✕` : "";
  folderChipEl.title = path ? t("folder.chip", { path }) : "";
}

const attachedEl = $<HTMLButtonElement>("attached");
/** Outside the menu, a chip says the page goes with the next message; clicking it takes that back. */
function renderAttached(): void {
  attachedEl.hidden = !attachEl.checked;
  attachedEl.textContent = `${$("attach-label").textContent} ✕`;
  attachedEl.title = t("attach.remove");
}

/** After a bug report: Copilot can open the issue, if the user's MCP servers are on. */
function offerIssue(report: string): void {
  const off = browserOnlyEl.checked;
  const line = add("msg notice", t(off ? "bug.issue.off" : "bug.issue.hint"));
  if (off) return;
  line.append(
    labelButton("retry", "bug.issue", () => {
      if (!ready || busy || running) return;
      post({ type: "hub", msg: { type: "prompt", blocks: [{ type: "text", text: issuePrompt(report) }] } });
    }),
  );
}

let suites: QaSuite[] = [];
/** `opening`: the starting page is not there yet, so no case has been sent. */
let running: { suite: QaSuite; results: QaResult[]; asserts: boolean[]; checks: CheckResult[]; screenshot?: string; opening: boolean } | undefined;

/** Sends the next case of the running suite. */
function runCase(): void {
  if (!running) return;
  const { suite, results } = running;
  const next = suite.cases[results.length]!;
  running.asserts = [];
  running.checks = [];
  running.screenshot = undefined;
  post({ type: "suite.checks", checks: next.checks ?? [], screenshot: $<HTMLInputElement>("bug-shot").checked });
  post({ type: "hub", msg: { type: "prompt", blocks: [{ type: "text", text: casePrompt(next, results.length + 1, suite.cases.length) }] } });
}

/** One case ended: with its answer, or undefined when it was stopped or failed. */
function suiteStep(answer: string | undefined): void {
  // An answer that ends while the starting page opens belongs to no case.
  if (!running || (running.opening && answer !== undefined)) return;
  const { suite, results } = running;
  if (answer !== undefined) {
    const result = caseResult(suite.cases[results.length]!, answer, running.asserts, running.checks);
    results.push(result.passed || !running.screenshot ? result : { ...result, screenshot: running.screenshot });
    if (results.length < suite.cases.length) return runCase();
  }
  running = undefined;
  const passed = results.filter((r) => r.passed).length;
  const line = add("msg notice", t("suite.done", { name: suite.name, passed, total: suite.cases.length }));
  const report = suiteReport(suite, results, new Date());
  line.append(labelButton("retry", "suite.report", () => download(fileName(suite.name, "md"), report, "text/markdown")));
}

/** Starts a QA suite. */
function runSuite(suite: QaSuite): void {
  if (!ready || busy || running || suite.cases.length === 0) return;
  (historyEl as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
  running = { suite, results: [], asserts: [], checks: [], opening: !!suite.url };
  add("msg notice", t("suite.start", { name: suite.name, total: suite.cases.length }));
  if (suite.url) post({ type: "suite.start", url: suite.url });
  else runCase();
}

/** Draws the buttons that start each suite. */
function renderSuites(): void {
  /** A button that starts one suite. */
  const button = (suite: QaSuite, cls: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = t("suite.run", { name: suite.name });
    b.onclick = () => runSuite(suite);
    return b;
  };
  $("welcome-suites").replaceChildren(...suites.map((s) => button(s, "chip")));
  $("suite-list").replaceChildren(
    ...suites.map((s) => {
      const li = document.createElement("li");
      li.append(button(s, "chat-open"));
      return li;
    }),
  );
}

const profileEl = $<HTMLSelectElement>("profile");
let profiles: Profile[] = [];

/** Fills the project profile selector. */
function renderProfiles(chosen: unknown): void {
  profileEl.replaceChildren(
    profileEl.options[0]!,
    ...profiles.map((p) => {
      const o = document.createElement("option");
      o.value = o.textContent = p.name;
      return o;
    }),
  );
  profileEl.value = typeof chosen === "string" && profiles.some((p) => p.name === chosen) ? chosen : "";
}

/** The record button and banner follow what the service worker says. */
function setRecording(on: boolean): void {
  $("record-banner").hidden = !on;
  $("record-user").textContent = t(on ? "record.stop" : "record.start");
  $("record-user").setAttribute("aria-pressed", String(on));
}

/** Copilot's own sessions, terminal ones included: picking one resumes it here. */
function renderSessions(list: CopilotSession[]): void {
  $("session-list").replaceChildren(
    ...list.map((s) => {
      const li = document.createElement("li");
      const open = document.createElement("button");
      open.type = "button";
      open.className = "chat-open";
      open.title = `${s.title}\n${s.cwd}`;
      const title = document.createElement("span");
      title.textContent = s.title;
      const date = document.createElement("small");
      date.textContent = `${DATE_FMT.format(s.updatedAt)} · ${s.cwd}`;
      open.append(title, date);
      open.onclick = () => {
        (historyEl as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
        if (s.id !== currentChat) void startSession(s.id);
      };
      li.append(open);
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
    // A restart replays the chat: a notice added before it would be lost.
    if (afterRestart) add("msg notice", afterRestart);
    afterRestart = "";
  } else if (state === "idle" && !currentChat) {
    void startSession();
  } else if (state === "idle" || state === "exited") {
    if (recoveryBudget.take(Date.now())) void startSession(currentChat, true);
  } else if (state === "error" && recovering) {
    recovering = false;
    if (recoveryBudget.take(Date.now())) void startSession(undefined, true);
  }
}

/** Reacts to a message coming from the host: status, session, models, answer end and so on. */
function onHub(msg: HubToExt): void {
  switch (msg.type) {
    case "status":
      showBanner(null);
      copilotStatus = { state: msg.copilot, message: msg.message };
      renderCopilotStatus();
      ready = msg.copilot === "ready";
      // The service worker drops its history on session.start: mirror that in every open panel.
      if (msg.copilot === "starting") {
        clearTranscript();
        effortEl.hidden = true;
        agentModeEl.hidden = true;
        usageEl.hidden = true;
        $("compact-hint").hidden = true;
        $("usage-tokens").textContent = "";
      }
      recover(msg.copilot);
      if (ready && pendingRun) runFromMenu(pendingRun);
      if (!ready) setBusy(false);
      if (msg.copilot === "error" && /No such agent/i.test(msg.message ?? "")) {
        agentEl2.dataset.chosen = "";
        agentEl2.value = "";
        void chrome.storage.local.set({ agent: "" });
      }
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
    case "effort":
      effortEl.replaceChildren(
        ...msg.available.map((level) => {
          const o = document.createElement("option");
          o.value = level;
          o.textContent = t("effort.option", { level });
          return o;
        }),
      );
      effortEl.value = msg.current;
      effortEl.hidden = msg.available.length === 0;
      break;
    case "agentMode":
      agentModeEl.replaceChildren(
        ...msg.available.map((m) => {
          const o = document.createElement("option");
          o.value = m;
          o.textContent = t(`agentMode.${m}`);
          return o;
        }),
      );
      agentModeEl.value = msg.current;
      agentModeEl.hidden = msg.available.length < 2;
      break;
    case "sessions":
      renderSessions(msg.list);
      break;
    case "tokens":
      $("usage-tokens").textContent = t("usage.tokens", {
        input: msg.input.toLocaleString(getLang()),
        output: msg.output.toLocaleString(getLang()),
      });
      break;
    case "usage":
      renderUsage(msg.used, msg.size);
      break;
    case "agents":
      renderAgents(msg.list);
      break;
    case "session.update":
      renderUpdate(describeUpdate(msg.update));
      break;
    case "folder":
      renderFolder(msg.path);
      // The hub could not open it: forget it, or every restart would fail again.
      if (!msg.path && folder) {
        folder = "";
        void chrome.storage.local.remove("folder").catch(() => {});
      }
      break;
    case "commands":
      copilotCommands = msg.commands;
      renderSlash();
      break;
    case "prompt.done": {
      dropRunningSteps();
      stepsEl = undefined;
      endAgent();
      setBusy(false);
      if (msg.stopReason !== "end_turn") offerRetry(add("msg notice", t("interrupted", { reason: msg.stopReason })));
      else {
        setBot("happy", 1600);
        const answer = [...messagesEl.querySelectorAll(".msg.agent")].at(-1);
        offerRetry(answer);
        // Announced once, when complete: reading every chunk would repeat the answer over and over.
        $("announce").textContent = answer?.getAttribute("data-source") ?? "";
      }
      suiteStep(msg.stopReason === "end_turn" ? ([...messagesEl.querySelectorAll(".msg.agent")].at(-1)?.getAttribute("data-source") ?? "") : undefined);
      break;
    }
    case "prompt.error":
      dropRunningSteps();
      $("announce").textContent = t("error", { message: msg.message });
      endAgent();
      setBusy(false);
      offerRetry(add("msg notice error", t("error", { message: msg.message })));
      suiteStep(undefined);
      setBot("sad", 2500);
      break;
  }
}

const countdowns = new Map<string, ReturnType<typeof setInterval>>();

/** Time left before the service worker denies by itself. */
function countdown(id: string, expiresAt: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "countdown";
  // Not read aloud every second.
  el.setAttribute("aria-hidden", "true");
  const total = Math.max(1, expiresAt - Date.now());
  /** Updates the countdown of a confirmation card. */
  const tick = () => {
    const left = Math.max(0, expiresAt - Date.now());
    el.textContent = t("confirm.expires", { s: Math.ceil(left / 1000) });
    el.style.setProperty("--left", String(left / total));
    if (!left) clearInterval(countdowns.get(id));
  };
  countdowns.set(id, setInterval(tick, 1000));
  tick();
  return el;
}

/** Shows a card that asks the user something, with its buttons. */
function addCard(
  id: string,
  kind: string,
  description: string,
  buttons: { label: string; onClick: () => void; key?: "y" | "x" }[],
  expiresAt?: number,
  preview?: string,
  detail?: string,
): void {
  if (cards.has(id)) return;
  const card = document.createElement("div");
  card.className = "card";
  const p = document.createElement("div");
  p.className = "text";
  p.append(icon(kind), ` ${description}`);
  const row = document.createElement("div");
  row.className = "buttons";
  for (const b of buttons) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = b.label;
    if (b.key) {
      btn.dataset.key = b.key;
      btn.setAttribute("aria-keyshortcuts", `Alt+${b.key.toUpperCase()}`);
    }
    btn.onclick = () => {
      removeCard(id);
      b.onClick();
    };
    row.append(btn);
  }
  card.setAttribute("role", "group");
  p.id = `card-${id}`;
  card.setAttribute("aria-labelledby", p.id);
  card.append(p);
  if (preview?.startsWith("data:image/")) {
    const img = document.createElement("img");
    img.className = "card-preview";
    img.src = preview;
    img.alt = t("confirm.preview");
    card.append(img);
  }
  if (detail) {
    const pre = document.createElement("pre");
    pre.className = "card-detail";
    pre.textContent = detail;
    // Long arguments scroll: the keyboard must reach them too.
    pre.tabIndex = 0;
    card.append(pre);
  }
  card.append(row);
  if (expiresAt) {
    const keys = document.createElement("div");
    keys.className = "keys";
    keys.textContent = t("confirm.keys");
    card.append(countdown(id, expiresAt), keys);
  }
  card.dataset.shownAt = String(Date.now());
  cards.set(id, card);
  requestsEl.append(card);
  refreshWaiting();
}

const MAX_UPLOAD = 5 * 1024 * 1024;

/** Copilot asks for a file: the user picks it here, or declines. Copilot never learns its path. */
function addFileCard(id: string, description: string): void {
  if (cards.has(id)) return;
  const card = document.createElement("div");
  card.className = "card";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", description);
  const p = document.createElement("div");
  p.className = "text";
  p.append(icon("shield"), ` ${description}`);
  const input = document.createElement("input");
  input.type = "file";
  input.setAttribute("aria-label", t("file.choose"));
  /** Sends the chosen file, or the refusal, and closes the card. */
  const reply = (file: PickedFile | null) => {
    removeCard(id);
    post({ type: "file.reply", id, file });
  };
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > MAX_UPLOAD) return void add("msg notice error", t("file.tooBig"));
    const reader = new FileReader();
    reader.onload = () => reply({ name: file.name, mimeType: file.type || "application/octet-stream", data: String(reader.result).split(",")[1] ?? "" });
    reader.readAsDataURL(file);
  };
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.textContent = t("deny");
  cancel.onclick = () => reply(null);
  const row = document.createElement("div");
  row.className = "buttons";
  row.append(input, cancel);
  card.append(p, row);
  cards.set(id, card);
  requestsEl.append(card);
  refreshWaiting();
}

/** Closes a card. */
function removeCard(id: string): void {
  const card = cards.get(id);
  cards.delete(id);
  clearInterval(countdowns.get(id));
  countdowns.delete(id);
  if (!card) return;
  void removeAnimated(card);
  refreshWaiting();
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

/** Hands the page content to whoever asked for it. */
function resolvePageContext(r: { context?: PageContext; error?: string }): void {
  const resolve = pageContextResolver;
  pageContextResolver = null;
  resolve?.(r);
}

/** Opens the connection to the service worker, reconnecting when it drops. */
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

/** Sends a message to the service worker; false when disconnected. */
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

/** Handles one message from the service worker. */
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
      scrollToEnd(true);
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
      /** Answers a confirmation card. */
      const reply = (choice: ConfirmChoice) => post({ type: "confirm.reply", id: m.id, choice });
      const buttons: Parameters<typeof addCard>[3] = [{ label: t("allow"), onClick: () => reply("allow"), key: "y" }];
      if (m.canAllowTurn) buttons.push({ label: t("allowTurn"), onClick: () => reply("turn") });
      if (m.canAlwaysAllow) buttons.push({ label: t("allowAlways"), onClick: () => reply("always") });
      buttons.push({ label: t("deny"), onClick: () => reply("deny"), key: "x" });
      addCard(m.id, "globe", m.description, buttons, m.expiresAt, m.preview);
      break;
    }
    case "permission": {
      /** The click handler that answers the permission request. */
      const reply = (optionId: string | null) => () => post({ type: "permission.reply", id: m.id, requestId: m.requestId, optionId });
      const buttons = [...m.options.map((o) => ({ label: o.name, onClick: reply(o.optionId) })), { label: t("cancel"), onClick: reply(null) }];
      addCard(m.id, "shield", m.title, buttons, undefined, undefined, m.detail);
      break;
    }
    case "question": {
      if (cards.has(m.id)) break;
      const card = questionCard(m.id, m.question, (answer) => {
        removeCard(m.id);
        post({ type: "question.reply", id: m.id, answer });
        add("msg notice", `❓ ${m.question.message} → ${answerText(m.question, answer)}`);
      });
      cards.set(m.id, card);
      requestsEl.append(card);
      refreshWaiting();
      break;
    }
    case "file.request":
      addFileCard(m.id, m.description);
      break;
    case "request.resolved":
      removeCard(m.id);
      break;
    case "tool.activity": {
      endAgent();
      if (m.name === "browser_assert" && (m.status === "done" || m.status === "error")) running?.asserts.push(m.status === "done");
      const doing = overlayView(m.name, {})?.label;
      if (m.status === "running") addStep(m.name, m.status, `${doing ?? t("activity.page")}…`, undefined);
      else if (m.step) addStep(m.name, m.status, m.step, m.detail, m.target);
      // The "running" pill of this call becomes its outcome.
      const el = (m.status !== "running" && runningPills.get(m.name)) || add("activity");
      if (m.status === "running") runningPills.set(m.name, el);
      else runningPills.delete(m.name);
      pill(el, `${m.name}${m.detail ? ` (${m.detail})` : ""}`, m.status);
      if (m.status === "running") setActivity(`${doing ?? t("activity.page")}…`);
      refreshComposer();
      break;
    }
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
    case "recording":
      if (m.code) download("copilot.spec.ts", m.code, "text/typescript");
      else add("msg notice", t("recording.empty"));
      break;
    case "page.hints.result":
      renderPageHints(m);
      break;
    case "record.state":
      setRecording(m.on);
      break;
    case "bug.report.result":
      if (m.markdown) {
        download("bug.md", m.markdown, "text/markdown");
        offerIssue(m.markdown);
      } else add("msg notice error", t("error", { message: m.error ?? "" }));
      break;
    case "har.result":
      if (m.har) download("network.har", m.har, "application/json");
      else add("msg notice error", t("error", { message: m.error ?? "" }));
      break;
    case "suite.checked":
      if (running) [running.checks, running.screenshot] = [m.results, m.screenshot];
      break;
    case "suite.started":
      if (!running?.opening) break;
      running.opening = false;
      if (m.error) {
        running = undefined;
        add("msg notice error", t("error", { message: m.error }));
      } else runCase();
      break;
    case "pick.result":
      pickEl.setAttribute("aria-pressed", "false");
      if (m.element) onPicked(m.element);
      else if (m.error) add("msg notice error", t("error", { message: m.error }));
      break;
  }
}

/** Asks the service worker for the content of a page. */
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

const attachIconEl = $<HTMLImageElement>("attach-icon");
const pageHintsEl = $("page-hints");
attachIconEl.onerror = () => (attachIconEl.hidden = true);

/** The "attach page" chip names the page it would attach. */
async function renderContext(): Promise<void> {
  const [tab] = (await chrome.tabs?.query({ active: true, lastFocusedWindow: true }).catch(() => [])) ?? [];
  const known = tab?.title && /^https?:/.test(tab.url ?? "") && !isExcluded(perm, tab.url);
  $("attach-label").textContent = known ? tab.title! : t("attach.label");
  renderAttached();
  const favicon = known && /^(https?:|data:image\/)/.test(tab.favIconUrl ?? "") ? tab.favIconUrl! : "";
  attachIconEl.hidden = !favicon;
  if (favicon) attachIconEl.src = favicon;
  pageHintsEl.replaceChildren();
  if (known && !chatEl.classList.contains("has-messages")) post({ type: "page.hints" });
}

/** Offers actions that fit the current page (form, table). */
function renderPageHints(hints: { form: boolean; table: boolean }): void {
  const wanted = [hints.form && ("form" as const), hints.table && ("table" as const)].filter((h) => !!h);
  pageHintsEl.replaceChildren(
    ...wanted.map((kind) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.append(icon(kind), t(`chip.${kind}`));
      chip.disabled = sendEl.disabled;
      chip.onclick = () => {
        inputEl.value = t(`chip.${kind}.prompt`);
        composerEl.requestSubmit();
      };
      return chip;
    }),
  );
}

chrome.tabs?.onActivated?.addListener(() => void renderContext());
chrome.tabs?.onUpdated?.addListener((_id, change, tab) => {
  if (tab.active && (change.title || change.favIconUrl || change.status === "complete")) void renderContext();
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

/** Sends what is in the composer, with its attachments. */
async function submit(): Promise<void> {
  const typed = inputEl.value.trim();
  if (ready && !busy && folderCommand(typed)) return;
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
    const about = selections.every((s) => s.element) ? "pick.prompt" : "selection.prompt";
    const first = text || (images.length ? "" : t(selections.length ? about : "mention.prompt"));
    const blocks: PromptBlock[] = first ? [{ type: "text", text: first }] : [];
    for (const img of images) blocks.push({ type: "image", ...img });
    if (attachEl.checked && !command) {
      const r = await requestPageContext();
      if (r.context) blocks.push(pageBlock(r.context));
      else add("msg notice error", t("page.attachFailed", { error: String(r.error) }));
    }
    for (const s of selections) {
      const picked = s.element && [`${t("pick.selector")}: ${s.element.selector}`, `${t("pick.text")}: ${s.text}`, `HTML: ${s.element.html}`].join("\n");
      blocks.push({ type: "text", text: picked ? elementBlock(quote(picked)) : selectionBlock(s.url, quote(s.text)) });
    }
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

/** What an element is, in the user's words, from its tag. */
const ELEMENT_KINDS: [RegExp, "kind.heading" | "kind.link" | "kind.button" | "kind.field" | "kind.image" | "kind.table"][] = [
  [/^h[1-6]$/, "kind.heading"],
  [/^a$/, "kind.link"],
  [/^button$/, "kind.button"],
  [/^(input|textarea|select)$/, "kind.field"],
  [/^(img|svg|picture)$/, "kind.image"],
  [/^table$/, "kind.table"],
];

/** A short name of a picked element for its chip: its kind and what it says, never its HTML or selector. */
function elementLabel(text: string, html: string): string {
  const tag = /^<([\w-]+)/.exec(html)?.[1]?.toLowerCase() ?? "?";
  const key = ELEMENT_KINDS.find(([pattern]) => pattern.test(tag))?.[1];
  const kind = key ? t(key) : t("kind.other", { tag });
  // Without visible text, the attribute that names it (of the element itself, not of its children).
  const named = /\s(?:aria-label|alt|placeholder|title)="([^"]*)"/.exec(html.slice(0, html.indexOf(">") + 1))?.[1];
  const name = (text || named || "").replace(/\s+/g, " ").trim();
  return name ? `${kind} «${name.length > 60 ? `${name.slice(0, 60)}…` : name}»` : kind;
}

/** Attaches the element picked on the page to the next prompt, as a chip above the composer. */
function onPicked(element: { selector: string; text: string; html: string }): void {
  const { selector, text, html } = element;
  addSnippet({ text, title: "", url: "", element: { selector, html, label: elementLabel(text, html) } });
  inputEl.focus();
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
  fieldError(savePromptNameEl, valid ? "" : t(asked.length ? "prompts.badName" : "prompts.emptyChat"));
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
$("chat-test").onclick = () => {
  (historyEl as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
  post({ type: "recording.export" });
};
$("chat-export").onclick = () => {
  const title = chatTitleEl.textContent || "Copilot";
  download(fileName(title, "md"), transcript(messagesEl, title, t("export.you")), "text/markdown");
};
/** A card just shown cannot be approved by a keystroke meant for something else. */
const KEY_GRACE_MS = 600;
document.addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.repeat || (e.code !== "KeyY" && e.code !== "KeyX")) return;
  const card = requestsEl.querySelector<HTMLElement>(".card:not(.leaving)");
  if (!card || Date.now() - Number(card.dataset.shownAt) < KEY_GRACE_MS) return;
  const button = card.querySelector<HTMLButtonElement>(`button[data-key="${e.code === "KeyY" ? "y" : "x"}"]`);
  if (!button) return;
  e.preventDefault();
  button.click();
});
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
/** Whether a drag carries files. */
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
$("add-image").onclick = () => {
  ($("attach-menu") as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
  imageFileEl.click();
};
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
    renderAttached();
    composerEl.requestSubmit();
  };
}
stopEl.onclick = () => void post({ type: "hub", msg: { type: "cancel" } });
$("new-session").onclick = () => void startSession();
bannerRetryEl.onclick = () => post({ type: "hub.retry" });
const allDialogEl = $<HTMLDialogElement>("all-dialog");
/** Stores the permission mode. */
const savePermMode = (mode: Mode) => chrome.storage.local.set({ perm: { ...perm, mode } });
modeEl.addEventListener("keydown", (e) => {
  const radios = [...modeEl.querySelectorAll<HTMLInputElement>("input[name=mode]")];
  const at = radios.indexOf(e.target as HTMLInputElement);
  if (at < 0) return;
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (step) radios[(at + step + radios.length) % radios.length]!.focus();
  else if (e.key === "Enter") radios[at]!.click();
  else return;
  e.preventDefault();
});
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
attachEl.addEventListener("change", renderAttached);
folderChipEl.onclick = () => {
  closeFolder();
  inputEl.focus();
};
attachedEl.onclick = () => {
  attachEl.checked = false;
  renderAttached();
  inputEl.focus();
};
for (const b of $("usage-menu").querySelectorAll<HTMLButtonElement>("[data-command]")) {
  b.onclick = () => {
    inputEl.value = b.dataset.command!;
    composerEl.requestSubmit();
  };
}
contextTierEl.onchange = () => void chrome.storage.local.set({ contextTier: contextTierEl.value });
agentEl2.onchange = () => {
  agentEl2.dataset.chosen = agentEl2.value;
  void chrome.storage.local.set({ agent: agentEl2.value });
};
void chrome.storage.local
  .get(["contextTier", "agent"])
  .then((r) => {
    contextTierEl.value = typeof r.contextTier === "string" ? r.contextTier : "";
    agentEl2.dataset.chosen = typeof r.agent === "string" ? r.agent : "";
    renderAgents([]);
  })
  .catch(() => {});
// Listed when the quick settings open: agent files can change at any time.
$("settings").addEventListener("toggle", (e) => {
  if ((e as ToggleEvent).newState === "open") post({ type: "hub", msg: { type: "agents.list", ...(folder ? { folder } : {}) } });
});
/** Closes the history menu. */
const closeHistory = () => (historyEl as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
$("bug-report").onclick = () => {
  closeHistory();
  add("msg notice", t("bug.collecting"));
  // The picture is the one part of the report nothing can redact: the user may leave it out.
  post({ type: "bug.report", screenshot: $<HTMLInputElement>("bug-shot").checked });
};
$("har-export").onclick = () => {
  closeHistory();
  add("msg notice", t("har.collecting"));
  post({ type: "har.export" });
};
$("record-user").onclick = () => {
  closeHistory();
  post({ type: "record.user", on: $("record-banner").hidden === true });
};
$("record-stop").onclick = () => void post({ type: "record.user", on: false });
$("compact-hint").onclick = () => {
  $("compact-hint").hidden = true;
  inputEl.value = "/compact";
  composerEl.requestSubmit();
};
profileEl.onchange = () => {
  const profile = profiles.find((p) => p.name === profileEl.value);
  if (profile) void chrome.storage.local.set(profileValues(profile, perm));
  else void chrome.storage.local.set({ profile: "" });
};
void chrome.storage.local
  .get(["qaSuites", "profiles", "profile"])
  .then((r) => {
    suites = (r.qaSuites as QaSuite[] | undefined) ?? [];
    profiles = (r.profiles as Profile[] | undefined) ?? [];
    renderSuites();
    renderProfiles(r.profile);
  })
  .catch(() => {});
agentModeEl.onchange = () => void post({ type: "hub", msg: { type: "mode.set", value: agentModeEl.value as AgentMode } });
// Listed only when asked for: Copilot reads them from disk.
sessionsEl.addEventListener("toggle", () => {
  if (sessionsEl.open && ready) post({ type: "hub", msg: { type: "sessions.list" } });
});
browserOnlyEl.onchange = () => void chrome.storage.local.set({ browserOnly: browserOnlyEl.checked });
void chrome.storage.local
  .get("browserOnly")
  .then((r) => (browserOnlyEl.checked = r.browserOnly === true))
  .catch(() => {});
effortEl.onchange = () => {
  post({ type: "hub", msg: { type: "effort.set", value: effortEl.value } });
  void chrome.storage.local.set({ effort: effortEl.value });
};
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
void settingsReady.then(renderContext);

chrome.storage.onChanged.addListener((changes) => {
  if (changes.lang) applyLang(resolveLang(changes.lang.newValue));
  if (changes.debug) setDebug(changes.debug.newValue === true);
  if (changes.theme) setTheme({ ...DEFAULT_THEME, ...(changes.theme.newValue as Partial<ThemeSettings> | undefined) });
  if (changes.chats) {
    chats = (changes.chats.newValue as ChatEntry[] | undefined) ?? [];
    renderChats();
  }
  if (changes.instructions) instructions = (changes.instructions.newValue as Instructions | undefined) ?? NO_INSTRUCTIONS;
  if (changes.folder) folder = (changes.folder.newValue as string | undefined) ?? "";
  if (changes.qaSuites) {
    suites = (changes.qaSuites.newValue as QaSuite[] | undefined) ?? [];
    renderSuites();
  }
  if (changes.profiles) {
    profiles = (changes.profiles.newValue as Profile[] | undefined) ?? [];
    renderProfiles(profileEl.value);
  }
  if (changes.contextTier) contextTierEl.value = String(changes.contextTier.newValue ?? "");
  if (changes.agent) {
    agentEl2.dataset.chosen = String(changes.agent.newValue ?? "");
    renderAgents([]);
  }
  if (changes.browserOnly) browserOnlyEl.checked = changes.browserOnly.newValue === true;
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
  if (changes.profile) profileEl.value = String(changes.profile.newValue ?? "");
  // Copilot takes these only when it starts, wherever they were changed (here or in the settings page).
  if (changes.browserOnly || changes.contextTier || changes.agent || changes.profile?.newValue) restart();
});
