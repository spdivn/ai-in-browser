// Content script: a small button next to text the user selects, to attach it to the next prompt.
import { isExcluded, type PermissionState } from "../background/permissions";
import { resolveLang, setLang, t } from "../i18n";
import type { SelectionMessage } from "../messages";
import { DEFAULT_THEME, readableColors, type ThemeSettings } from "../sidepanel/theme";

const HOST_TAG = "cib-selection";
const MAX_TEXT = 10_000;

let enabled = false;
let accent = "#8250d8";
let host: HTMLElement | undefined;

/** Removes the floating button. */
function hide(): void {
  host?.remove();
  host = undefined;
}

/** One action of the floating button. */
function button(label: string, action: SelectionMessage["action"], text: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  // Keeps the selection while clicking.
  b.onmousedown = (e) => e.preventDefault();
  b.onclick = (e) => {
    // A script of the page must not put text into the user's prompt.
    if (!e.isTrusted) return;
    hide();
    void chrome.runtime.sendMessage({ type: "selection", action, text } satisfies SelectionMessage).catch(() => {});
  };
  return b;
}

/** Draws the actions next to the selected text. */
function show(text: string, rect: { bottom: number; right: number }): void {
  hide();
  // One left by a copy of this script from before the extension was updated.
  document.querySelectorAll(HOST_TAG).forEach((el) => el.remove());
  host = document.createElement(HOST_TAG);
  const top = Math.min(rect.bottom + 6, window.innerHeight - 40);
  const left = Math.max(8, Math.min(rect.right - 40, window.innerWidth - 240));
  host.style.cssText = `all:initial;position:fixed;z-index:2147483646;top:${Math.max(8, top)}px;left:${left}px`;
  // Closed: neither the page nor Copilot's page reading looks inside.
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    div { display: flex; gap: 2px; padding: 3px; border-radius: 10px; background: #1f2328; box-shadow: 0 4px 14px rgba(0,0,0,.3); }
    button { border: 0; border-radius: 7px; padding: 5px 10px; background: transparent; color: #fff; cursor: pointer;
      font: 500 12px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; white-space: nowrap; }
    button:hover, button:focus-visible { background: ${accent}; }`;
  const bar = document.createElement("div");
  bar.append(button(t("selection.add"), "add", text), button(t("selection.explain"), "explain", text));
  root.append(style, bar);
  document.documentElement.append(host);
}

/** Inputs whose selected text may be offered; passwords and the like never. */
const TEXT_INPUTS = ["text", "search", "url", "tel"];

/** The form field being edited, also inside open shadow roots. */
function editedField(): HTMLInputElement | HTMLTextAreaElement | undefined {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : undefined;
}

/** The text selected inside a field, which the page's own selection does not report. */
function fieldText(field: HTMLInputElement | HTMLTextAreaElement): string {
  const plain = field instanceof HTMLTextAreaElement || TEXT_INPUTS.includes(field.type);
  // A password shown in clear, a card number or a one-time code is still a secret.
  if (!plain || /password|cc-|one-time-code/.test(field.getAttribute("autocomplete") ?? "")) return "";
  return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0).trim();
}

/** The selected text and where it is: in the field being edited (placed at the pointer), else in the page. */
function selected(at?: { x: number; y: number }): { text: string; rect: { bottom: number; right: number } } | undefined {
  const field = editedField();
  if (field) {
    const box = field.getBoundingClientRect();
    // A field has no rectangle for its selection; and what sits under it (save, cancel) should stay free.
    return { text: fieldText(field), rect: at ? { bottom: at.y + 10, right: at.x + 40 } : box };
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return undefined;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return rect.width || rect.height ? { text: String(selection).trim(), rect } : undefined;
}

/** Shows or hides the button according to the current selection. */
function check(at?: { x: number; y: number }): void {
  // While Copilot works on the page, selections are its own. Without a runtime id this copy is disconnected
  // (the extension was reloaded) and its button could do nothing.
  if (!chrome.runtime?.id || !enabled || document.getElementById("cib-agent-overlay") || document.getElementById("cib-picker")) return hide();
  const found = selected(at);
  if (!found || found.text.length < 2) return hide();
  show(found.text.slice(0, MAX_TEXT), found.rect);
}

/** Whether an event happened on our own button. */
const inside = (e: Event) => !!host && e.composedPath().includes(host);
// The selection is final only after the event has been handled.
document.addEventListener("mouseup", (e) => void (e.isTrusted && !inside(e) && setTimeout(check, 0, { x: e.clientX, y: e.clientY })), true);
document.addEventListener("keyup", (e) => {
  if (e.key === "Escape") hide();
  else if (e.isTrusted && (e.shiftKey || e.key === "a")) setTimeout(check, 0);
});
document.addEventListener("mousedown", (e) => void (!inside(e) && hide()), true);
document.addEventListener("scroll", hide, { capture: true, passive: true });

/** Re-reads the settings that decide whether and how the button appears. */
async function refresh(): Promise<void> {
  const r = await chrome.storage.local.get(["selectionButton", "lang", "perm", "theme"]);
  const colors = readableColors({ ...DEFAULT_THEME, ...(r.theme as Partial<ThemeSettings> | undefined), contrast: false });
  if (colors.fg === "#fff") accent = colors.userTo;
  setLang(resolveLang(r.lang));
  enabled = r.selectionButton !== false && !isExcluded((r.perm as PermissionState | undefined) ?? { mode: "ask", allowlist: [] }, location.href);
  if (!enabled) hide();
}
chrome.storage.onChanged.addListener((changes) => {
  if (changes.selectionButton || changes.lang || changes.perm || changes.theme) void refresh().catch(() => {});
});
void refresh().catch(() => {});
