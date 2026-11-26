import type { OverlayView } from "./overlay-labels";
import { overlayHide, overlayShow } from "./overlay-page";

export const OVERLAY_TITLE = "Copilot sta lavorando qui";
const MOVE_MS = 450;
const IDLE_HIDE_MS = 15_000;

let overlayTabId: number | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

async function run(tabId: number, func: (...a: any[]) => unknown, args: unknown[]): Promise<void> {
  await chrome.scripting.executeScript({ target: { tabId }, func, args } as any);
}

/** Show/move the in-page overlay, then wait for the cursor animation. Never throws (chrome:// pages etc.). */
export async function showOverlay(tabId: number, view: OverlayView): Promise<void> {
  clearTimeout(idleTimer);
  if (overlayTabId !== undefined && overlayTabId !== tabId) await run(overlayTabId, overlayHide, [true]).catch(() => {});
  overlayTabId = tabId;
  try {
    await run(tabId, overlayShow, [view.label, view.ref, view.click, OVERLAY_TITLE]);
    await new Promise((r) => setTimeout(r, MOVE_MS));
  } catch {
    // Page not scriptable: act without overlay.
  }
  idleTimer = setTimeout(() => void hideOverlay(), IDLE_HIDE_MS);
}

export async function hideOverlay(immediate = false): Promise<void> {
  clearTimeout(idleTimer);
  const tabId = overlayTabId;
  if (tabId === undefined) return;
  if (!immediate) overlayTabId = undefined;
  await run(tabId, overlayHide, [immediate]).catch(() => {});
}
