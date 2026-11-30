import { t } from "../i18n";
import type { OverlayView } from "./overlay-labels";
import { DEFAULT_THEME, readableColors, type ThemeSettings } from "../sidepanel/theme";
import { overlayHide, overlayShow, overlayWaiting } from "./overlay-page";

const IDLE_HIDE_MS = 15_000;

let overlayTabId: number | undefined;
let last: OverlayView | undefined;
/** The Stop button's label, or nothing when the overlay must not offer it. */
const stopLabel = (view: OverlayView) => (view.trusted ? null : t("overlay.stop"));
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Runs a function in a tab and returns its result. */
async function run<T>(tabId: number, func: (...a: any[]) => T, args: unknown[]): Promise<Awaited<T> | undefined> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args } as any);
  return res?.result as Awaited<T> | undefined;
}

/** The user's theme, dark enough for the white text on it. */
async function themeAccent(): Promise<[string, string]> {
  const stored = await chrome.storage.local.get("theme").then(
    (r) => r.theme as Partial<ThemeSettings> | undefined,
    () => undefined,
  );
  const c = readableColors({ ...DEFAULT_THEME, ...stored, contrast: false });
  return c.fg === "#fff" ? [c.userFrom, c.userTo] : ["#6e40c9", "#8250d8"];
}

/** The theme's main color. */
export const accentColor = async (): Promise<string> => (await themeAccent())[0];

/** Relabels a visible overlay while a confirmation or a question is open. Never throws. */
export async function waitingOverlay(): Promise<void> {
  if (overlayTabId !== undefined) await run(overlayTabId, overlayWaiting, [t("overlay.waiting")]).catch(() => {});
}

/** Show/move the in-page overlay, then wait for the cursor animation. Never throws (chrome:// pages etc.). */
export async function showOverlay(tabId: number, view: OverlayView): Promise<void> {
  clearTimeout(idleTimer);
  if (overlayTabId !== undefined && overlayTabId !== tabId) await run(overlayTabId, overlayHide, [true]).catch(() => {});
  overlayTabId = tabId;
  try {
    last = view;
    const shown = await run(tabId, overlayShow, [view.label, view.ref, view.click, t("overlay.title"), null, stopLabel(view), await themeAccent()]);
    if (shown?.wait) await new Promise((r) => setTimeout(r, shown.wait));
  } catch {
    // Page not scriptable: act without overlay.
  }
}

/** Moves the cursor to another element during the same action, and waits for it to arrive. Never throws. */
export async function pointAt(tabId: number, ref: string): Promise<void> {
  if (!last || !/^e\d+$/.test(ref)) return;
  const shown = await run(tabId, overlayShow, [last.label, ref, last.click, t("overlay.title"), null, stopLabel(last)]).catch(() => undefined);
  if (shown?.wait) await new Promise((r) => setTimeout(r, shown.wait));
}

/** Moves the visible cursor along with a trusted drag. Never throws. */
export async function glideCursor(tabId: number, to: { x: number; y: number }, ms: number): Promise<void> {
  if (!last) return;
  await run(tabId, overlayShow, [last.label, null, false, t("overlay.title"), { ...to, ms }, null]).catch(() => {});
}

/** (Re)start the idle timer that fades the overlay out; call after each tool finishes. */
export function armIdle(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => void hideOverlay(), IDLE_HIDE_MS);
}

/**
 * Hide the overlay on the tracked tab and, if given, on tabId too.
 * Resolves true if something was removed (for immediate hides, after a fresh frame was painted).
 */
export async function hideOverlay(immediate = false, tabId?: number): Promise<boolean> {
  clearTimeout(idleTimer);
  const tabs = new Set([overlayTabId, tabId].filter((t): t is number => t !== undefined));
  if (!immediate) overlayTabId = undefined;
  const removed = await Promise.all([...tabs].map((t) => run(t, overlayHide, [immediate]).catch(() => false)));
  return removed.some(Boolean);
}
