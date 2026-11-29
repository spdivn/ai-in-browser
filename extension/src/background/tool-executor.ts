import type { ToolResult } from "../../../shared/protocol";
import {
  KEYS,
  MAX_CPU_THROTTLE,
  MAX_FORM_FIELDS,
  MAX_RESPONSIVE_WIDTHS,
  MAX_WAIT_SECONDS,
  MODIFIERS,
  RESPONSIVE_WIDTHS,
  isHistoryStep,
} from "../../../shared/tools";
import { auditPage, pagePerformance, runAxe } from "./audit-page";
import { readStorage, stylesOf, uploadBytes, uploadFile } from "./qa-page";
import { downloadsOf } from "./downloads";
import { baselineOf, compare, saveBaseline } from "./visual";
import { mocksOf, requestOf, setMocks, type MockRule } from "./debugger";
import { isSecretName, redactBody, redactHeaders } from "./redact";
import type { PageContext } from "../messages";
import { answerDialogs, consoleLines, hold, isHeld, networkLines, rememberViewport, viewportOf, watchEvent, withDebugger, type Send } from "./debugger";
import { glideCursor, hideOverlay, pointAt } from "./overlay";
import { joinGroup } from "./tab-group";
import { frameLocation, frameUrl, parseRef, prefixRefs, refsOf } from "./frames";
import { EXCLUDED_REASON, isBlockedUrl } from "./permissions";
import { redactText } from "./redact";
import { accentColor } from "./overlay";
import { pickElement, type PickedElement } from "./picker-page";
import {
  canAnimate,
  clickRef,
  dragPoints,
  editableText,
  findElements,
  fullPageMetrics,
  getLinks,
  getPageText,
  getTables,
  hasFocus,
  readPage,
  refPoint,
  refRect,
  scrollPage,
  selectEditable,
  typeRef,
  waitCheck,
  type PageResult,
} from "./page-scripts";

let targetTabId: number | undefined;

const KEY_CODES: Record<string, number> = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  PageUp: 33,
  PageDown: 34,
  Home: 36,
  End: 35,
};

/** A successful result holding one text. */
const text = (t: string): ToolResult => ({ ok: true, content: [{ type: "text", text: t }] });
/** Turns what a page script returned into a tool result. */
const fromPage = (r: PageResult): ToolResult => (r.ok ? text(r.text) : { ok: false, error: r.error });
/** Waits for the given milliseconds. */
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

/** The tab tools act on: the one the model selected, or the active one. */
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

const PAGE_SCRIPT_TIMEOUT_MS = 15_000;

/** Runs a function inside a tab or one of its frames and returns its result, with a time limit. */
async function runInTab<T>(tabId: number, func: (...args: any[]) => T, args: unknown[] = [], frameId = 0): Promise<T> {
  // A page blocked by alert()/confirm() or a busy loop never answers: fail instead of hanging the tool.
  const [res] = await within(
    chrome.scripting.executeScript({ target: frameId ? { tabId, frameIds: [frameId] } : { tabId }, func, args } as any),
    PAGE_SCRIPT_TIMEOUT_MS,
    "La pagina non risponde (forse una finestra di dialogo aperta).",
  );
  if (!res || res.result === undefined) throw new Error("Script non eseguito nella pagina.");
  return res.result as T;
}

const MAX_FRAMES = 20;

/** The iframes Copilot may look into: excluded and protected ones are left out. */
async function readableFrames(tabId: number, excluded: (url?: string) => boolean): Promise<{ frameId: number; url: string }[]> {
  const results = await within(
    chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: frameUrl }),
    PAGE_SCRIPT_TIMEOUT_MS,
    "La pagina non risponde (forse una finestra di dialogo aperta).",
  ).catch(() => []);
  return results
    .flatMap((r) => (r.frameId && typeof r.result === "string" ? [{ frameId: r.frameId, url: r.result }] : []))
    .filter((f) => !excluded(f.url) && !isBlockedUrl(f.url))
    .slice(0, MAX_FRAMES);
}

/** The output of a script run in each readable iframe, with refs marked by frame; `keep` drops empty ones. */
async function framesOutput(
  tabId: number,
  excluded: (url?: string) => boolean,
  func: (...args: any[]) => string,
  args: unknown[],
  keep: (output: string) => string,
): Promise<string[]> {
  const parts: string[] = [];
  for (const f of await readableFrames(tabId, excluded)) {
    // A frame may vanish while we read the others.
    const output = keep(await runInTab(tabId, func, args, f.frameId).catch(() => ""));
    if (output) parts.push(`--- iframe ${f.url}\n${prefixRefs(output, f.frameId)}`);
  }
  return parts;
}

/** Trusted mouse input and element captures use top-page coordinates, which a frame's elements do not have. */
function topRef(ref: unknown): string {
  const { frameId, local } = parseRef(ref);
  if (frameId) throw new Error("Non supportato per elementi dentro un iframe: usa browser_click o browser_type.");
  return local;
}

/** Resolves when the tab finishes loading. checkNow: also resolve if it is already complete (not for navigations not yet started). */
function waitForLoad(tabId: number, checkNow: boolean, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve) => {
    /** Stops waiting for the page load. */
    const done = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    /** Ends the wait when this tab finishes loading. */
    const listener = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (id === tabId && info.status === "complete") done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    if (checkNow) {
      chrome.tabs.get(tabId).then((t) => {
        if (t.status === "complete") done();
      }, done);
    }
  });
}

/** CDP's modifier bit for each name in MODIFIERS. */
const MODIFIER_BITS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
/** Editing shortcuts the browser itself would run: synthetic key events need the command named. */
const EDIT_COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", x: "cut", z: "undo" };

/** Converts "ctrl+shift" into the DevTools protocol's modifier bits. */
function parseModifiers(raw: unknown): number {
  const names = String(raw ?? "")
    .split("+")
    .map((m) => m.trim())
    .filter(Boolean);
  return names.reduce((bits, name) => {
    const bit = MODIFIER_BITS[name];
    if (bit === undefined) throw new Error(`Modificatore non supportato: ${name} (usa ${MODIFIERS.join(", ")}).`);
    return bits | bit;
  }, 0);
}

/** Presses one key in the tab through the DevTools protocol, so the page sees a real key press. */
async function pressKey(tabId: number, key: string, rawModifiers: unknown): Promise<void> {
  const modifiers = parseModifiers(rawModifiers);
  const char = /^[a-zA-Z0-9]$/.test(key) ? key : undefined;
  const code = KEYS.includes(key) ? KEY_CODES[key] : char?.toUpperCase().charCodeAt(0);
  if (code === undefined) throw new Error(`Tasto non supportato: ${key}`);
  await withDebugger(tabId, async (send) => {
    const physical = char ? (/\d/.test(char) ? `Digit${char}` : `Key${char.toUpperCase()}`) : key;
    const base = { key, code: physical, windowsVirtualKeyCode: code, ...(modifiers ? { modifiers } : {}) };
    // With Control/Alt/Meta a key is a shortcut: it types nothing.
    const shortcut = (modifiers & ~MODIFIER_BITS.Shift) !== 0;
    const typed = shortcut ? undefined : key === "Enter" ? "\r" : char;
    const command = modifiers & (MODIFIER_BITS.Control | MODIFIER_BITS.Meta) ? EDIT_COMMANDS[key.toLowerCase()] : undefined;
    await send("Input.dispatchKeyEvent", { ...base, type: "keyDown", ...(typed ? { text: typed } : {}), ...(command ? { commands: [command] } : {}) });
    await send("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  });
}

/** Double and right clicks need trusted mouse events: element.click() cannot produce them. */
async function mouseClick(tabId: number, ref: string, button: "double" | "right"): Promise<ToolResult> {
  const p = await runInTab(tabId, refPoint, [topRef(ref)]);
  if (!p.ok) return { ok: false, error: p.error };
  await withDebugger(tabId, async (send) => {
    const at = { x: p.x, y: p.y, button: button === "right" ? "right" : "left" };
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
    for (const clickCount of button === "double" ? [1, 2] : [1]) {
      await send("Input.dispatchMouseEvent", { ...at, type: "mousePressed", clickCount });
      await send("Input.dispatchMouseEvent", { ...at, type: "mouseReleased", clickCount });
    }
  });
  return text(button === "double" ? `Doppio click su ${ref}.` : `Click destro su ${ref}.`);
}

/** One mouse event per display frame while someone is watching. */
const FRAME_MS = 16;
const DRAG_MS = 450;

/** Drags one element onto another with real mouse events. */
async function drag(tabId: number, from: string, to: string): Promise<ToolResult> {
  const p = await runInTab(tabId, dragPoints, [topRef(from), topRef(to)]);
  if (!p.ok) return { ok: false, error: p.error };
  // A background tab is not watched: fewer events, no pacing.
  const watched = (await chrome.tabs.get(tabId)).active;
  const steps = watched ? Math.ceil(DRAG_MS / FRAME_MS) : 5;
  await withDebugger(tabId, async (send) => {
    // An HTML5 draggable does not follow synthetic mouse moves: Chrome hands us its data and we drop it.
    const intercepted = watchEvent<{ data: unknown }>(tabId, "Input.dragIntercepted");
    try {
      await send("Input.setInterceptDrags", { enabled: true });
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p.from });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...p.from, button: "left", clickCount: 1 });
      const glide = watched ? glideCursor(tabId, p.to, DRAG_MS) : undefined;
      const start = Date.now();
      for (let i = 1; i <= steps; i++) {
        const time = i / steps;
        const eased = time * time * time * (10 - 15 * time + 6 * time * time);
        /** The point of the drag path between two coordinates at the current step. */
        const at = (a: number, b: number) => Math.round(a + (b - a) * eased);
        // Paced against the clock, so slow commands do not stretch the movement.
        if (watched) await sleep(Math.max(0, start + i * FRAME_MS - Date.now()));
        await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at(p.from.x, p.to.x), y: at(p.from.y, p.to.y), button: "left", buttons: 1 });
      }
      await glide;
      const dragged = await intercepted.get(200);
      if (dragged) {
        for (const type of ["dragEnter", "dragOver", "drop"]) await send("Input.dispatchDragEvent", { type, ...p.to, data: dragged.data });
      }
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p.to, button: "left", clickCount: 1 });
    } finally {
      intercepted.stop();
      await send("Input.setInterceptDrags", { enabled: false }).catch(() => {});
    }
  });
  await sleep(300);
  return text(`Trascinato ${from} su ${to}.`);
}

/**
 * Chrome only lets a debugger answer a dialog it saw open: the answer is set before the action that opens it,
 * on a held session. A dialog already open on a held tab is answered at once.
 */
async function setDialogAnswer(tabId: number, args: Record<string, unknown>): Promise<ToolResult> {
  const answer = { accept: args.action === "accept", ...(args.text === undefined ? {} : { promptText: String(args.text) }) };
  const send = await hold(tabId);
  answerDialogs(tabId, answer);
  const verb = answer.accept ? "accettata" : "annullata";
  try {
    await within(send("Page.handleJavaScriptDialog", { ...answer }), SCRIPT_TIMEOUT_MS, "La finestra di dialogo non risponde.");
    return text(`Finestra di dialogo ${verb}.`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no dialog/i.test(msg)) throw e;
  }
  return text(`Le prossime finestre di dialogo della pagina saranno ${answer.accept ? "accettate" : "annullate"} fino alla fine della risposta.`);
}

/** Screenshots a single element. */
async function captureElement(tabId: number, ref: string): Promise<ToolResult> {
  const r = await runInTab(tabId, refRect, [topRef(ref)]);
  if (!r.ok) return { ok: false, error: r.error };
  await sleep(100);
  const clip = { x: r.x, y: r.y, width: Math.min(r.width, MAX_SHOT_PX), height: Math.min(r.height, MAX_SHOT_PX), scale: 1 };
  return withDebugger(tabId, async (send) => {
    const shot = send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 80, captureBeyondViewport: true, clip });
    const { data } = await within(shot, SCRIPT_TIMEOUT_MS, "Screenshot non riuscito: tempo scaduto.");
    return { ok: true, content: [{ type: "image", mimeType: "image/jpeg", data }] };
  });
}

/** Keeps the lines containing `filter`, ignoring case. */
function matching(lines: string[], filter: unknown): string[] {
  const needle = String(filter ?? "").toLowerCase();
  return needle ? lines.filter((l) => l.toLowerCase().includes(needle)) : lines;
}

/** Same pace as typeRef: about 28 characters a second, 2.5 s at most. */
const KEYSTROKE_MS = 35;
const MAX_KEYSTROKES = 70;

/** Types like a real keyboard (trusted input): rich editors (Teams, CKEditor, ProseMirror…) ignore synthetic DOM edits. */
async function insertTrusted(tabId: number, ref: string, value: string, animate: boolean): Promise<boolean> {
  const chars = Array.from(value);
  const size = animate ? Math.max(1, Math.ceil(chars.length / MAX_KEYSTROKES)) : chars.length || 1;
  try {
    return await withDebugger(tabId, async (send) => {
      for (let at = 0; at === 0 || at < chars.length; at += size) {
        if (at > 0) {
          await sleep(KEYSTROKE_MS);
          // A popup or a script took the focus: the rest must not land somewhere else.
          if (!(await runInTab(tabId, hasFocus, [ref]))) return false;
        }
        await send("Input.insertText", { text: chars.slice(at, at + size).join("") });
      }
      return true;
    });
  } catch {
    return false; // e.g. DevTools already attached
  }
}

/** Collapses spaces, to compare typed text with what the field holds. */
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Types a value into a field, falling back to real input events for rich editors, and checks that it was kept. */
async function typeInto(tabId: number, ref: string, value: string): Promise<ToolResult> {
  const { frameId, local } = parseRef(ref);
  // Someone watching sees it typed; a background tab gets it at once.
  const animate = await runInTab(tabId, canAnimate, [], frameId).catch(() => false);
  /** Writes the value with the page script, animated when someone is watching. */
  const write = (id: string, frame = 0) =>
    animate
      ? runInTab(tabId, typeRef as (r: string, v: string, a: boolean) => PageResult, [id, value, true], frame)
      : runInTab(tabId, typeRef, [id, value], frame);
  // Trusted input goes wherever the keyboard focus is, which may not be the approved frame: DOM editing only there.
  if (frameId) return fromPage(await write(local, frameId));
  const sel = await runInTab(tabId, selectEditable, [ref]);
  if (!sel.ok) return fromPage(await write(ref));
  /** Whether the editor now contains the typed text. */
  const accepted = async () => {
    await sleep(150);
    const r = await runInTab(tabId, editableText, [ref]);
    return r.ok && norm(r.text).includes(norm(value).slice(0, 60));
  };
  await sleep(50); // let the editor sync its selection model
  if ((await insertTrusted(tabId, ref, value, animate)) && (await accepted())) return text(`Testo inserito in ${ref}.`);
  const r = await runInTab(tabId, typeRef, [ref, value]);
  if (r.ok && !(await accepted()))
    return { ok: false, error: `Il campo ${ref} non ha accettato il testo: prova browser_click sul campo e poi di nuovo browser_type.` };
  return fromPage(r);
}

/** If an action started a navigation, waits for it and says so: refs of the previous page are stale. */
async function noteNavigation(tabId: number, before: string | undefined, r: ToolResult, excluded: (url?: string) => boolean): Promise<ToolResult> {
  if (!r.ok) return r;
  let tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || (tab.status !== "loading" && tab.url === before)) return r;
  if (tab.status === "loading") {
    await waitForLoad(tabId, true);
    tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab) return r;
  }
  const where = excluded(tab.url) ? "(sito escluso)" : redactText(`${tab.title} (${tab.url})`);
  const first = r.content[0]?.type === "text" ? r.content[0].text : "";
  return text(`${first}\nLa pagina è cambiata: ${where}. I ref precedenti non valgono più.`);
}

/** Tabs opened by `openerId` while an action runs. */
function watchNewTabs(openerId: number): { ids: number[]; stop: () => void } {
  const ids: number[] = [];
  /** Notes tabs opened by this one. */
  const listener = (tab: chrome.tabs.Tab) => {
    if (tab.openerTabId === openerId && tab.id !== undefined) ids.push(tab.id);
  };
  chrome.tabs.onCreated?.addListener(listener);
  return { ids, stop: () => chrome.tabs.onCreated?.removeListener(listener) };
}

/** Runs an action, then reports where it led: another page in this tab, or new tabs (which join the group). */
async function followAction(tabId: number, excluded: (url?: string) => boolean, pause: number, action: () => Promise<ToolResult>): Promise<ToolResult> {
  const before = (await chrome.tabs.get(tabId)).url;
  const opened = watchNewTabs(tabId);
  try {
    const result = await action();
    await sleep(pause);
    const r = await noteNavigation(tabId, before, result, excluded);
    if (!r.ok || opened.ids.length === 0) return r;
    const lines = [r.content[0]?.type === "text" ? r.content[0].text : ""];
    for (const id of opened.ids) {
      await joinGroup(id);
      await waitForLoad(id, true, 5000);
      const tab = await chrome.tabs.get(id).catch(() => undefined);
      if (tab)
        lines.push(
          `Si è aperta la tab ${id}: ${excluded(tab.url) ? "(sito escluso)" : redactText(`${tab.title} (${tab.url})`)}. Usa browser_tab_select per lavorarci.`,
        );
    }
    return text(lines.join("\n"));
  } finally {
    opened.stop();
  }
}

/** Runs a ref script in the frame that owns the ref. */
async function inFrame(tabId: number, ref: unknown, func: (ref: string) => PageResult): Promise<ToolResult> {
  const { frameId, local } = parseRef(ref);
  return fromPage(await runInTab(tabId, func, [local], frameId));
}

/** Moves the mouse over an element. */
async function hover(tabId: number, ref: string): Promise<ToolResult> {
  const p = await runInTab(tabId, refPoint, [topRef(ref)]);
  if (!p.ok) return { ok: false, error: p.error };
  await withDebugger(tabId, (send) => send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }));
  await sleep(300); // let hover menus open
  return text(`Mouse su ${ref}.`);
}

/** Fills several fields in order, stopping at the first that fails. */
async function fillForm(tabId: number, fields: unknown): Promise<ToolResult> {
  if (!Array.isArray(fields) || fields.length === 0) return { ok: false, error: "Nessun campo da compilare." };
  if (fields.length > MAX_FORM_FIELDS) return { ok: false, error: `Troppi campi (${fields.length}): massimo ${MAX_FORM_FIELDS} per chiamata.` };
  const done: string[] = [];
  for (const f of fields as { ref?: unknown; value?: unknown }[]) {
    const ref = String(f?.ref);
    // The cursor goes to each field in turn (it is already on the first).
    if (done.length) await pointAt(tabId, ref);
    const r = await typeInto(tabId, ref, String(f?.value ?? ""));
    if (!r.ok) return { ok: false, error: done.length ? `${r.error} Campi già compilati: ${done.join(", ")}.` : r.error };
    done.push(ref);
  }
  return text(`Compilati ${done.length} campi: ${done.join(", ")}.`);
}

/** Waits until a text or element appears (or disappears), up to a timeout. */
async function waitFor(tabId: number, args: Record<string, unknown>): Promise<ToolResult> {
  const want = args.text ? String(args.text) : null;
  const selector = args.selector ? String(args.selector) : null;
  if (!want && !selector) return { ok: false, error: "Indica text e/o selector." };
  const gone = args.state === "gone";
  const seconds = Math.min(Math.max(Number(args.timeout ?? 10) || 10, 0.25), MAX_WAIT_SECONDS);
  const what = [want && `testo "${want}"`, selector && `selettore ${selector}`].filter(Boolean).join(" e ");
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    // While the page is navigating the script cannot run: keep polling.
    const r = await runInTab(tabId, waitCheck, [want, selector, gone ? "gone" : "visible"]).catch(() => ({ met: false, error: undefined }));
    if (r.error) return { ok: false, error: r.error };
    if (r.met) return text(gone ? `Scomparso: ${what}.` : `Trovato: ${what}.`);
    if (Date.now() >= deadline) return { ok: false, error: `Timeout: ${what} ${gone ? "ancora presente" : "non trovato"} dopo ${seconds} s.` };
    await sleep(250);
  }
}

/**
 * Checks what a test expects. The report quotes only what was asked, never the page, so a failure
 * can travel as an error: a QA suite then fails the case whatever the model concludes.
 */
async function assertPage(tabId: number, args: Record<string, unknown>): Promise<ToolResult> {
  const want = args.text ? String(args.text) : null;
  const selector = args.selector ? String(args.selector) : null;
  const url = args.url ? String(args.url) : null;
  const gone = args.state === "gone";
  const noErrors = args.noConsoleErrors === "true";
  const noFailures = args.noFailedRequests === "true";
  if (!want && !selector && !url && !noErrors && !noFailures) return { ok: false, error: "Indica almeno una condizione da verificare." };
  const recording = isHeld(tabId);
  if (noErrors || noFailures) await hold(tabId);
  const seconds = Math.min(Math.max(Number(args.timeout ?? 5) || 0, 0), MAX_WAIT_SECONDS);
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const checks: [boolean, string][] = [];
    if (want || selector) {
      const what = [want && `testo "${want}"`, selector && `selettore ${selector}`].filter(Boolean).join(" e ");
      const r = await runInTab(tabId, waitCheck, [want, selector, gone ? "gone" : "visible"]).catch(() => ({ met: false, error: undefined }));
      if (r.error) return { ok: false, error: r.error };
      checks.push([r.met, `${what} ${gone ? "assente" : "presente"}`]);
    }
    if (url) checks.push([!!(await chrome.tabs.get(tabId)).url?.includes(url), `l'URL contiene "${url}"`]);
    if (noErrors) {
      // The browser asks for /favicon.ico on its own: a site without one is not broken.
      const errors = consoleLines(tabId).filter((l) => /^\[(error|exception)\]/.test(l) && !/\/favicon\.ico\)$/.test(l)).length;
      checks.push([!errors, `nessun errore in console${errors ? ` (${errors}: leggili con browser_console)` : ""}`]);
    }
    if (noFailures) {
      const failed = networkLines(tabId, true).length;
      // Requests made before the recording are unknown: that is not a pass.
      const note = !recording ? " (la registrazione parte ora: ricarica la pagina e ripeti)" : failed ? ` (${failed}: vedi browser_network)` : "";
      checks.push([recording && !failed, `nessuna richiesta fallita${note}`]);
    }
    const passed = checks.every(([ok]) => ok);
    if (passed || Date.now() >= deadline || (noFailures && !recording)) {
      const report = [`VERIFICA ${passed ? "SUPERATA" : "FALLITA"}`, ...checks.map(([ok, label]) => `${ok ? "✔" : "✖"} ${label}`)].join("\n");
      return passed ? text(report) : { ok: false, error: report };
    }
    await sleep(250);
  }
}

const MAX_BODY = 8000;
/** Shortens a request body, saying how much was left out. */
const clipBody = (s: string) => (s.length > MAX_BODY ? `${s.slice(0, MAX_BODY)}\n… (${s.length - MAX_BODY} caratteri omessi)` : s);

/** Headers, bodies and timing of one recorded request, with secrets redacted. */
async function requestDetail(tabId: number, n: number, excluded: (url?: string) => boolean): Promise<ToolResult> {
  const r = requestOf(tabId, n);
  if (!r) return { ok: false, error: `Richiesta #${n} non trovata: usa browser_network.` };
  if (excluded(r.url)) return { ok: false, error: EXCLUDED_REASON };
  const send = await hold(tabId);
  const got = await send<{ body?: string; base64Encoded?: boolean }>("Network.getResponseBody", { requestId: r.id }).catch(() => undefined);
  const body = got?.body === undefined ? "(non disponibile)" : got.base64Encoded ? `(binario, ${got.body.length} caratteri in base64)` : redactBody(got.body);
  return text(
    [
      `#${r.n} ${r.method} ${redactText(r.url)}`,
      `Stato: ${r.status}${r.mimeType ? ` · ${r.mimeType}` : ""}${r.ms === undefined ? "" : ` · ${r.ms} ms`}`,
      "Header della richiesta:",
      ...redactHeaders(r.requestHeaders),
      ...(r.postData ? ["Corpo inviato:", clipBody(redactBody(r.postData))] : []),
      "Header della risposta:",
      ...redactHeaders(r.responseHeaders),
      "Corpo della risposta:",
      clipBody(body),
    ].join("\n"),
  );
}

/** Adds, replaces or removes the rules that answer or block requests of a tab. */
async function mock(tabId: number, args: Record<string, unknown>): Promise<ToolResult> {
  const pattern = args.pattern ? String(args.pattern) : "";
  if (!pattern) {
    if (isHeld(tabId)) await setMocks(tabId, []);
    return text("Regole di mock rimosse.");
  }
  const status = Math.round(Number(args.status ?? 200));
  if (!(status >= 100 && status <= 599)) return { ok: false, error: "status non valido: tra 100 e 599." };
  const rule: MockRule = {
    pattern: pattern.includes("*") ? pattern : `*${pattern}*`,
    block: args.block === "true",
    status,
    body: String(args.body ?? ""),
    contentType: String(args.contentType ?? "application/json"),
  };
  await setMocks(tabId, [...mocksOf(tabId).filter((m) => m.pattern !== rule.pattern), rule]);
  return text(`Mock attivo fino alla fine della risposta: ${rule.pattern} → ${rule.block ? "bloccata" : `${rule.status}`}.`);
}

/** The page's accessibility tree as indented text. */
async function accessibilityTree(tabId: number): Promise<ToolResult> {
  const { nodes } = await withDebugger(tabId, (send) => send<{ nodes: any[] }>("Accessibility.getFullAXTree"));
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines: string[] = [];
  /** Writes one node and its children, skipping those a screen reader ignores. */
  const walk = (node: any, depth: number) => {
    const role = String(node.role?.value ?? "");
    const name = String(node.name?.value ?? "").trim();
    // Layout wrappers and text runs add nothing to what a screen reader announces.
    const skip = node.ignored || role === "InlineTextBox" || ((role === "generic" || role === "none") && !name);
    if (!skip && lines.length < 600) {
      const states = (node.properties ?? [])
        .filter(
          (p: any) =>
            ["disabled", "required", "checked", "expanded", "level", "invalid", "focused"].includes(p.name) &&
            p.value?.value !== false &&
            p.value?.value !== "false",
        )
        .map((p: any) => (p.value?.value === true ? p.name : `${p.name}=${String(p.value?.value)}`));
      lines.push(
        `${"  ".repeat(Math.min(depth, 12))}${role}${name ? ` ${JSON.stringify(name.slice(0, 120))}` : ""}${states.length ? ` [${states.join(", ")}]` : ""}`,
      );
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) walk(child, skip ? depth : depth + 1);
    }
  };
  if (nodes[0]) walk(nodes[0], 0);
  return text(redactText(lines.join("\n")) || "Albero di accessibilità vuoto.");
}

/** Lists cookies or web storage entries; cookie values and secret entries stay hidden. */
async function storage(tabId: number, kind: string): Promise<ToolResult> {
  if (kind === "cookies") {
    const tab = await chrome.tabs.get(tabId);
    const { cookies } = await withDebugger(tabId, (send) => send<{ cookies: any[] }>("Network.getCookies", { urls: [tab.url] }));
    const lines = cookies.map((c) => {
      const flags = [c.httpOnly && "HttpOnly", c.secure && "Secure", c.sameSite && `SameSite=${c.sameSite}`].filter(Boolean).join(", ");
      const until = c.session ? "sessione" : new Date(c.expires * 1000).toISOString().slice(0, 10);
      return `${c.name} (${String(c.value).length} caratteri, valore nascosto) · ${c.domain}${c.path} · scade: ${until}${flags ? ` · ${flags}` : ""}`;
    });
    return text(lines.join("\n") || "Nessun cookie.");
  }
  if (kind !== "local" && kind !== "session") return { ok: false, error: `Tipo non supportato: ${kind}.` };
  const entries = await runInTab(tabId, readStorage, [kind]);
  const lines = entries.map(([k, v]) => `${k} = ${isSecretName(k) ? `(nascosto, ${v.length} caratteri)` : redactBody(v).slice(0, 200)}`);
  return text(lines.join("\n") || "Nessuna voce.");
}

export interface ToolTarget {
  /** Tab the call will run on (pinned across confirmation). */
  tabId?: number;
  /** URL whose domain governs the permission decision for this call. */
  url?: string;
  /** Set when the call works inside an iframe: `url` is then the frame's, `pageUrl` the tab's. */
  frameId?: number;
  /** The tab's URL when `url` is not it: inside an iframe, or the page browser_navigate leaves. */
  pageUrl?: string;
}

/** Which tab and address a call would touch, so that permissions can be decided before running it. */
export async function resolveTarget(name: string, args: Record<string, unknown>): Promise<ToolTarget> {
  if (name === "browser_tabs_list") return {};
  if (name === "browser_tab_new") return { url: String(args.url) };
  if (name === "browser_tab_select" || name === "browser_tab_close") {
    const tab = await chrome.tabs.get(Number(args.tabId));
    return { tabId: tab.id, url: tab.url };
  }
  const tab = await targetTab();
  if (name === "browser_navigate" && !isHistoryStep(args.url)) return { tabId: tab.id, url: String(args.url), pageUrl: tab.url };
  const frames = [...new Set(refsOf(args).map((r) => parseRef(r).frameId))];
  if (frames.some((f) => f !== 0)) {
    // One approval covers one site: a call cannot straddle frames.
    if (frames.length > 1) throw new Error("I ref di una chiamata devono stare nello stesso frame: fai una chiamata per frame.");
    const frameId = frames[0]!;
    return { tabId: tab.id, url: await frameLocation(tab.id!, frameId, tab.url), frameId, pageUrl: tab.url };
  }
  return { tabId: tab.id, url: tab.url };
}

/** Page content the user attaches to a prompt: excluded sites are refused here too. */
export async function getPageContext(excluded: (url?: string) => boolean, tabId?: number): Promise<PageContext> {
  const tab = tabId === undefined ? await targetTab() : await chrome.tabs.get(tabId);
  if (excluded(tab.url)) throw new Error(EXCLUDED_REASON);
  const { url, title, text, selection } = await runInTab(tab.id!, getPageText);
  await joinGroup(tab.id);
  return { url, title, text, selection };
}

/** Screenshot without activating the tab (CDP renders background tabs too). Undefined if unavailable. */
async function captureInBackground(tabId: number, timeoutMs = 4000): Promise<string | undefined> {
  try {
    return await withDebugger(tabId, async (send) => {
      const shot = send<{ data?: string }>("Page.captureScreenshot", { format: "jpeg", quality: 80 });
      const res = await Promise.race([shot, sleep(timeoutMs).then(() => undefined)]);
      return res?.data ? `data:image/jpeg;base64,${res.data}` : undefined;
    });
  } catch {
    return undefined; // e.g. DevTools already attached
  }
}

/** A screenshot of the visible area of a tab, without bringing it to the front when possible. */
async function captureTab(tabId: number): Promise<string> {
  const tab = await chrome.tabs.get(tabId);
  // While a viewport is emulated only CDP renders it faithfully.
  if (!tab.active || isHeld(tabId)) {
    const bg = await captureInBackground(tabId);
    if (bg) return bg;
    if (isHeld(tabId)) throw new Error("Screenshot non riuscito: riprova.");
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
    if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(msg))
      throw new Error("Troppi screenshot ravvicinati: attendi un secondo e riprova.", { cause: e });
    throw new Error(`Screenshot non riuscito: ${msg}`, { cause: e });
  } finally {
    if (previous?.id !== undefined) await chrome.tabs.update(previous.id, { active: true }).catch(() => {});
  }
}

/** Longer images are rejected by the models. */
const MAX_SHOT_PX = 8000;
const MAX_TEXT = 20_000;
const SCRIPT_TIMEOUT_MS = 10_000;

const MAX_TREE = 40_000;
/** Truncates long text, saying so. */
const clip = (t: string, max = MAX_TEXT) => (t.length > max ? `${t.slice(0, max)}\n… (troncato)` : t);

/** Keeps the newest lines (they are the interesting ones), whole. */
function tail(lines: string[]): string {
  let size = 0;
  let from = lines.length;
  while (from > 0 && size + lines[from - 1].length + 1 <= MAX_TEXT) size += lines[--from].length + 1;
  return (from ? ["… (righe più vecchie omesse)", ...lines.slice(from)] : lines).join("\n");
}

/** Fails with a message when a promise does not settle in time. */
function within<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms)));
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** A screenshot of the whole page, beyond the viewport. */
async function captureFullPage(tabId: number): Promise<ToolResult> {
  const m = await runInTab(tabId, fullPageMetrics);
  const emulated = viewportOf(tabId);
  // An emulated viewport renders 1 image px per CSS px.
  const dpr = emulated ? 1 : m.dpr;
  const max = Math.floor(MAX_SHOT_PX / dpr);
  return withDebugger(tabId, async (send) => {
    const base = emulated ?? { width: m.width, height: m.height, mobile: false };
    const scale = emulated ? 1 : 0; // 0 keeps the device's own pixel ratio
    // The document does not scroll but a container does: grow the viewport until it shows everything.
    const grow = m.extra > 0 && base.height < max;
    if (grow) {
      await send("Emulation.setDeviceMetricsOverride", { ...base, height: Math.min(base.height + m.extra, max), deviceScaleFactor: scale });
    }
    try {
      if (grow) await sleep(300); // let the page react to the resize
      return await shootDocument(send, dpr, max, m.extra > max - base.height);
    } finally {
      if (grow) {
        if (emulated) await send("Emulation.setDeviceMetricsOverride", { ...emulated, deviceScaleFactor: 1 });
        else await send("Emulation.clearDeviceMetricsOverride");
      }
    }
  });
}

/** Captures the document up to a maximum height, scaled to keep the image reasonable. */
async function shootDocument(send: Send, dpr: number, max: number, containerCut: boolean): Promise<ToolResult> {
  const { cssContentSize: size } = await send("Page.getLayoutMetrics");
  const width = Math.ceil(size.width);
  const height = Math.min(Math.ceil(size.height), max);
  const params = { format: "jpeg", quality: 80, captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } };
  const { data } = await within(send("Page.captureScreenshot", params), SCRIPT_TIMEOUT_MS, "Screenshot non riuscito: tempo scaduto.");
  const cut = containerCut || height < size.height;
  const note = `Pagina ${width}×${height} px CSS, ${dpr} px immagine per px CSS${cut ? `; troncata a ${height} px di altezza` : ""}.`;
  return {
    ok: true,
    content: [
      { type: "image", mimeType: "image/jpeg", data },
      { type: "text", text: note },
    ],
  };
}

/** Runs in the page: returnByValue would turn DOMRect and other host objects into {}, JSON.stringify honours toJSON. */
const TO_JSON = "function () { return JSON.stringify(this); }";

/** Runs the model's JavaScript in the page with a time limit and returns the value. */
async function evaluate(tabId: number, code: string): Promise<ToolResult> {
  return withDebugger(tabId, async (send) => {
    const params = { expression: code, awaitPromise: true, replMode: true, timeout: SCRIPT_TIMEOUT_MS };
    const late = "Script non terminato entro 10 secondi.";
    let res = await within(send("Runtime.evaluate", params), SCRIPT_TIMEOUT_MS, late);
    // replMode awaits `await` in the code, not a promise the code ends with.
    if (!res.exceptionDetails && res.result.subtype === "promise") {
      res = await within(send("Runtime.awaitPromise", { promiseObjectId: res.result.objectId }), SCRIPT_TIMEOUT_MS, late);
    }
    const error = res.exceptionDetails;
    if (error) return { ok: false, error: clip(String(error.exception?.description ?? error.exception?.value ?? error.text)) } as ToolResult;
    const { value, unserializableValue, type, objectId, description } = res.result;
    if (objectId === undefined) return text(clip(unserializableValue ?? (value === undefined ? type : JSON.stringify(value))));
    const json = await send("Runtime.callFunctionOn", { objectId, functionDeclaration: TO_JSON, returnByValue: true }).catch(() => undefined);
    await send("Runtime.releaseObject", { objectId }).catch(() => {});
    // Functions, cycles and the like have no JSON form.
    return text(clip(json?.result?.value ?? String(description ?? type)));
  });
}

/** Emulates a viewport size, or removes the emulation. */
async function setViewport(tabId: number, args: Record<string, unknown>): Promise<ToolResult> {
  if (args.width === undefined) {
    if (isHeld(tabId)) await (await hold(tabId))("Emulation.clearDeviceMetricsOverride");
    rememberViewport(tabId, undefined);
    return text("Viewport ripristinato.");
  }
  const width = Math.round(Number(args.width));
  const height = Math.round(Number(args.height ?? 900));
  /** Whether a size is within the supported range. */
  const valid = (n: number) => n >= 200 && n <= 4000;
  if (!valid(width) || !valid(height)) return { ok: false, error: "Dimensioni non valide: larghezza e altezza tra 200 e 4000 px." };
  const send = await hold(tabId);
  const viewport = { width, height, mobile: width < 768 };
  await send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1 });
  rememberViewport(tabId, viewport);
  await sleep(300); // let the page react to the resize
  return text(`Viewport impostato a ${width}×${height} (vale fino alla fine della risposta).`);
}

/** The key under which a visual baseline is stored. */
const baselineName = async (tabId: number, name: string): Promise<string> => {
  const url = (await chrome.tabs.get(tabId)).url;
  // Per site: a name reused elsewhere must not compare two different sites.
  return `${url ? new URL(url).origin : ""}|${name}`;
};

/** The image part of a tool result, from a data URL. */
const imagePart = (dataUrl: string) => ({ type: "image" as const, mimeType: "image/jpeg", data: dataUrl.slice(dataUrl.indexOf(",") + 1) });

/** One screenshot (kept, saved or compared) per width, then back to the viewport there was. */
async function responsive(tabId: number, args: Record<string, unknown>): Promise<ToolResult> {
  const action = String(args.action);
  if (!["capture", "save", "compare"].includes(action)) return { ok: false, error: `Azione non supportata: ${action}.` };
  if (action !== "capture" && !args.name) return { ok: false, error: "Indica name per salvare o confrontare." };
  const widths = args.widths
    ? String(args.widths)
        .split(",")
        .map((w) => Number(w.trim()))
    : RESPONSIVE_WIDTHS;
  if (widths.length > MAX_RESPONSIVE_WIDTHS || !widths.every((w) => Number.isInteger(w) && w >= 200 && w <= 4000))
    return { ok: false, error: `widths non valido: al massimo ${MAX_RESPONSIVE_WIDTHS} larghezze tra 200 e 4000 px.` };
  await hideOverlay(true, tabId);
  const before = viewportOf(tabId);
  const send = await hold(tabId);
  const name = args.name ? await baselineName(tabId, String(args.name)) : "";
  const content: Extract<ToolResult, { ok: true }>["content"] = [];
  /** Adds a line of text to the result. */
  const say = (t: string) => content.push({ type: "text", text: t });
  try {
    for (const width of widths) {
      const viewport = { width, height: 900, mobile: width < 768 };
      await send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1 });
      rememberViewport(tabId, viewport);
      await sleep(300); // let the page react to the resize
      const shot = await captureTab(tabId);
      if (action === "capture") {
        say(`${width} px`);
        content.push(imagePart(shot));
      } else if (action === "save") {
        await saveBaseline(`${name}@${width}`, shot);
        say(`${width} px: riferimento salvato.`);
      } else {
        const baseline = await baselineOf(`${name}@${width}`);
        if (!baseline) {
          say(`${width} px: nessun riferimento salvato.`);
          continue;
        }
        const d = await compare(baseline, shot);
        say(`${width} px: ${d.percent}% di pixel diversi (${d.sizes}).`);
        if (d.percent > 0) content.push(imagePart(d.image));
      }
    }
  } finally {
    if (before) await send("Emulation.setDeviceMetricsOverride", { ...before, deviceScaleFactor: 1 });
    else await send("Emulation.clearDeviceMetricsOverride");
    rememberViewport(tabId, before);
  }
  return { ok: true, content };
}

/** CDP figures of the DevTools network presets (ms and bytes per second). */
const NETWORKS: Record<string, { offline: boolean; latency: number; downloadThroughput: number; uploadThroughput: number }> = {
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  "slow-3g": { offline: false, latency: 2000, downloadThroughput: 50_000, uploadThroughput: 50_000 },
  "fast-3g": { offline: false, latency: 563, downloadThroughput: 180_000, uploadThroughput: 84_000 },
  // Not a preset of the tool: what turns the emulation off.
  none: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
};

/** Every call states the whole emulation: what it omits goes back to normal. Detaching drops it all. */
async function emulate(tabId: number, args: Record<string, unknown>): Promise<ToolResult> {
  const rate = Number(args.cpuThrottle ?? 1);
  if (!(rate >= 1 && rate <= MAX_CPU_THROTTLE)) return { ok: false, error: `cpuThrottle non valido: tra 1 e ${MAX_CPU_THROTTLE}.` };
  const network = args.network === undefined ? NETWORKS.none : NETWORKS[String(args.network)];
  if (!network) return { ok: false, error: `Rete non supportata: ${String(args.network)}.` };
  const features = [
    ["prefers-color-scheme", args.colorScheme],
    ["prefers-reduced-motion", args.reducedMotion],
  ].flatMap(([name, value]) => (value === undefined ? [] : [{ name, value: String(value) }]));
  const send = await hold(tabId);
  await send("Emulation.setEmulatedMedia", { media: String(args.media ?? ""), features });
  await send("Network.emulateNetworkConditions", network);
  await send("Emulation.setCPUThrottlingRate", { rate });
  const set = Object.entries(args).map(([k, v]) => `${k}=${String(v)}`);
  return text(set.length ? `Emulazione attiva (fino alla fine della risposta): ${set.join(", ")}.` : "Emulazione ripristinata.");
}

/** Runs a tool on tabId (pinned by the caller) or, if omitted, on the current target tab. */
/** `excluded` tells the sites the user excluded: their titles and URLs are not returned. */
async function visualDiff(tabId: number, args: Record<string, unknown>, excluded: (url?: string) => boolean): Promise<ToolResult> {
  /** Takes the screenshot the comparison is about: the page or one element. */
  const take = () => executeTool("browser_screenshot", args.ref === undefined ? {} : { ref: args.ref }, tabId, excluded);
  let shot = await take();
  // Chrome allows only a couple of captures of the visible tab per second.
  if (!shot.ok && shot.error.startsWith("Troppi screenshot")) {
    await sleep(1100);
    shot = await take();
  }
  if (!shot.ok) return shot;
  const image = shot.content.find((c) => c.type === "image");
  if (image?.type !== "image") return { ok: false, error: "Screenshot non riuscito." };
  const current = `data:${image.mimeType};base64,${image.data}`;
  const name = await baselineName(tabId, String(args.name));
  if (args.action === "save") {
    await saveBaseline(name, current);
    return text(`Riferimento «${String(args.name)}» salvato.`);
  }
  const baseline = await baselineOf(name);
  if (!baseline) return { ok: false, error: `Nessun riferimento «${String(args.name)}» per questo sito: salvalo prima con action 'save'.` };
  const d = await compare(baseline, current);
  return {
    ok: true,
    content: [
      { type: "text", text: `${d.percent}% di pixel diversi (${d.sizes}).` },
      { type: "image", data: d.image.slice(d.image.indexOf(",") + 1), mimeType: "image/jpeg" },
    ],
  };
}

/** Runs one already authorized tool on a tab; every failure becomes a tool error. */
export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  tabId?: number,
  excluded: (url?: string) => boolean = () => false,
): Promise<ToolResult> {
  /** The tab of this call. */
  const tid = async () => tabId ?? (await targetTab()).id!;
  try {
    switch (name) {
      case "browser_tabs_list": {
        const tabs = await chrome.tabs.query({});
        const current = await targetTab().catch(() => undefined);
        /** One tab as a line of the list, hiding excluded sites. */
        const line = (t: chrome.tabs.Tab) => (excluded(t.url) ? "(sito escluso)" : redactText(`${t.title}\t${t.url}`));
        return text(tabs.map((t) => `${t.id === current?.id ? "*" : " "} ${t.id}\t${line(t)}`).join("\n"));
      }
      case "browser_tab_select": {
        // Target only: the tab is not brought to the front, so the user keeps their current tab.
        const tab = await chrome.tabs.get(Number(args.tabId));
        if (!tab?.id) return { ok: false, error: "Tab non trovata." };
        targetTabId = tab.id;
        return text(`Tab ${tab.id} selezionata (in background): ${tab.title}`);
      }
      case "browser_get_page_text": {
        const p = await runInTab(await tid(), getPageText, [Number(args.offset ?? 0)]);
        const more = p.next === undefined ? "" : `\n(${p.total} caratteri in tutto: continua con offset=${p.next})`;
        return text(`Title: ${p.title}\nURL: ${redactText(p.url)}\n\n${p.text}${more}`);
      }
      case "browser_get_links":
        return text(redactText(await runInTab(await tid(), getLinks, [args.filter ? String(args.filter) : null])));
      case "browser_get_tables":
        return text(await runInTab(await tid(), getTables));
      case "browser_read_page": {
        const id = await tid();
        const top = (await runInTab(id, readPage)).replace(/^URL: .*$/m, (line) => redactText(line));
        // Without the three header lines: frames with nothing to show are skipped.
        const frames = await framesOutput(id, excluded, readPage, [], (o) => o.split("\n").slice(3).join("\n"));
        return text(clip([top, ...frames].join("\n"), MAX_TREE));
      }
      case "browser_find": {
        const id = await tid();
        const query = String(args.query);
        const top = await runInTab(id, findElements, [query]);
        const frames = await framesOutput(id, excluded, findElements, [query], (o) => (o.startsWith("[") ? o : ""));
        const parts = frames.length && !top.startsWith("[") ? frames : [top, ...frames];
        return text(clip(parts.join("\n")));
      }
      case "browser_screenshot": {
        const id = await tid();
        await hideOverlay(true, id);
        if (args.ref) return await captureElement(id, String(args.ref));
        if (args.area === "full") return await captureFullPage(id);
        const dataUrl = await captureTab(id);
        return { ok: true, content: [{ type: "image", mimeType: "image/jpeg", data: dataUrl.split(",")[1] }] };
      }
      case "browser_request":
        return requestDetail(await tid(), Number(args.id), excluded);
      case "browser_mock":
        return mock(await tid(), args);
      case "browser_accessibility":
        return accessibilityTree(await tid());
      case "browser_styles": {
        const { frameId, local } = parseRef(args.ref);
        const r = await runInTab(await tid(), stylesOf, [local], frameId);
        return r.ok ? text(r.text) : { ok: false, error: r.text };
      }
      case "browser_storage":
        return storage(await tid(), String(args.kind));
      case "browser_upload": {
        const { frameId, local } = parseRef(args.ref);
        const r = await runInTab(await tid(), uploadFile, [local, String(args.name), String(args.content), String(args.mimeType ?? "text/plain")], frameId);
        return r.ok ? text(r.text) : { ok: false, error: r.text };
      }
      case "browser_request_file": {
        // Put there by the service worker after the user picked it: the model cannot pass one.
        const file = args.file as { name: string; mimeType: string; data: string } | undefined;
        if (!file) return { ok: false, error: "Nessun file scelto." };
        const { frameId, local } = parseRef(args.ref);
        const r = await runInTab(await tid(), uploadBytes, [local, file.name, file.mimeType, file.data], frameId);
        return r.ok ? text(r.text) : { ok: false, error: r.text };
      }
      case "browser_downloads":
        return text(await downloadsOf(await tid(), Math.min(Math.max(Number(args.wait ?? 0) || 0, 0), MAX_WAIT_SECONDS), excluded));
      case "browser_visual_diff":
        return visualDiff(await tid(), args, excluded);
      case "browser_responsive":
        return await responsive(await tid(), args);
      case "browser_audit": {
        const id = await tid();
        if (args.full !== "true") return text(clip(redactText(await runInTab(id, auditPage))));
        await chrome.scripting.executeScript({ target: { tabId: id }, files: ["axe.min.js"] });
        return text(clip(redactText(await runInTab(id, runAxe as unknown as () => string))));
      }
      case "browser_performance":
        return text(clip(redactText(await runInTab(await tid(), pagePerformance as unknown as () => string))));
      case "browser_emulate":
        return await emulate(await tid(), args);
      case "browser_evaluate":
        return await evaluate(await tid(), String(args.code));
      case "browser_set_viewport":
        return await setViewport(await tid(), args);
      case "browser_console": {
        const id = await tid();
        await hold(id);
        return text(redactText(tail(matching(consoleLines(id), args.filter))) || "Nessun messaggio in console.");
      }
      case "browser_network": {
        const id = await tid();
        await hold(id);
        return text(
          redactText(tail(matching(networkLines(id, args.failed === "true"), args.filter))) ||
            "Nessuna richiesta registrata: la registrazione è partita ora, ricarica la pagina (browser_navigate) e richiama browser_network.",
        );
      }
      case "browser_navigate": {
        if (!isHistoryStep(args.url)) webUrl(args.url);
        const id = await tid();
        const loaded = waitForLoad(id, false);
        if (args.url === "back") await chrome.tabs.goBack(id);
        else if (args.url === "forward") await chrome.tabs.goForward(id);
        else if (args.url === "reload") await chrome.tabs.reload(id);
        else await chrome.tabs.update(id, { url: String(args.url) });
        await loaded;
        const t = await chrome.tabs.get(id);
        return text(excluded(t.url) ? "Pagina caricata (sito escluso)." : redactText(`Pagina caricata: ${t.title} (${t.url})`));
      }
      case "browser_click": {
        const id = await tid();
        return await followAction(id, excluded, 500, async () =>
          args.button === "double" || args.button === "right" ? await mouseClick(id, String(args.ref), args.button) : await inFrame(id, args.ref, clickRef),
        );
      }
      case "browser_drag":
        return await drag(await tid(), String(args.ref), String(args.toRef));
      case "browser_dialog":
        return await setDialogAnswer(await tid(), args);
      case "browser_hover":
        return await hover(await tid(), String(args.ref));
      case "browser_type":
        return await typeInto(await tid(), String(args.ref), String(args.text));
      case "browser_fill_form":
        return await fillForm(await tid(), args.fields);
      case "browser_wait_for":
        return await waitFor(await tid(), args);
      case "browser_assert":
        return await assertPage(await tid(), args);
      case "browser_press_key": {
        const id = await tid();
        return await followAction(id, excluded, 300, async () => {
          await pressKey(id, String(args.key), args.modifiers);
          return text(`Tasto ${args.modifiers ? `${args.modifiers}+${args.key}` : args.key} premuto.`);
        });
      }
      case "browser_scroll": {
        const { frameId, local } = args.ref ? parseRef(args.ref) : { frameId: 0, local: null };
        const id = await tid();
        const smooth = (await chrome.tabs.get(id)).active;
        return fromPage(
          await runInTab(id, scrollPage as (d: string, r: string | null, s: boolean) => PageResult, [String(args.direction ?? "down"), local, smooth], frameId),
        );
      }
      case "browser_tab_new": {
        const tab = await chrome.tabs.create({ url: webUrl(args.url), active: false });
        targetTabId = tab.id;
        await joinGroup(tab.id);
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

/** The element the user clicks on the active tab, or undefined if they gave up. */
export async function pickOnActiveTab(excluded: (url?: string) => boolean, hint: string): Promise<PickedElement | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error("Nessuna tab attiva.");
  if (excluded(tab.url)) throw new Error(EXCLUDED_REASON);
  await joinGroup(tab.id);
  // No time limit here: the user takes their time, and the script gives up by itself.
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: pickElement, args: [hint, await accentColor()] });
  const element = res?.result as PickedElement | null | undefined;
  return element ? { selector: element.selector, text: redactText(element.text), html: redactText(element.html) } : undefined;
}

/** What the user has selected on a tab ("" when nothing, or when the page cannot be scripted). */
export async function selectedText(tabId: number): Promise<string> {
  const { selection } = await runInTab(tabId, getPageText);
  return selection.trim();
}
