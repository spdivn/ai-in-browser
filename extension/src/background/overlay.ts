import type { OverlayView } from "./overlay-labels";
import { overlayHide, overlayShow } from "./overlay-page";

export const OVERLAY_TITLE = "Copilot sta lavorando qui";
const MOVE_MS = 450;
const IDLE_HIDE_MS = 15_000;

let overlayTabId: number | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

async function run<T>(tabId: number, func: (...a: any[]) => T, args: unknown[]): Promise<Awaited<T> | undefined> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args } as any);
  return res?.result as Awaited<T> | undefined;
}

/** Show/move the in-page overlay, then wait for the cursor animation. Never throws (chrome:// pages etc.). */
export async function showOverlay(tabId: number, view: OverlayView): Promise<void> {
  clearTimeout(idleTimer);
  if (overlayTabId !== undefined && overlayTabId !== tabId) await run(overlayTabId, overlayHide, [true]).catch(() => {});
  overlayTabId = tabId;
  try {
    const shown = await run(tabId, overlayShow, [view.label, view.ref, view.click, OVERLAY_TITLE]);
    if (shown && !shown.reducedMotion) await new Promise((r) => setTimeout(r, MOVE_MS));
  } catch {
    // Page not scriptable: act without overlay.
  }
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
