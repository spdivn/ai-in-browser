/** Small page visits for the panel's own conveniences: never part of a tool call, never sent to the model. */
import { parseRef } from "./frames";
import { pageShape, viewportRect } from "./qa-page";
import { targetsOf, unmarkTargets } from "./targets-page";

const PREVIEW_WIDTH = 320;

/**
 * A picture of the element about to be acted on, for the confirmation card. Only when its tab is the one on screen:
 * no tab is activated and no debugger attached for it.
 */
export async function previewOf(tabId: number | undefined, ref: unknown): Promise<string | undefined> {
  if (tabId === undefined || typeof ref !== "string") return undefined;
  try {
    const { frameId, local } = parseRef(ref);
    const tab = await chrome.tabs.get(tabId);
    if (frameId || !tab.active) return undefined;
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: viewportRect, args: [local] });
    const r = res?.result;
    if (!r) return undefined;
    const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 70 });
    const bitmap = await createImageBitmap(await (await fetch(shot)).blob());
    const pad = 24;
    const x = Math.max(0, (r.x - pad) * r.dpr);
    const y = Math.max(0, (r.y - pad) * r.dpr);
    const width = Math.min(bitmap.width - x, (r.width + pad * 2) * r.dpr);
    const height = Math.min(bitmap.height - y, (r.height + pad * 2) * r.dpr);
    if (width < 1 || height < 1) return undefined;
    const scale = Math.min(1, PREVIEW_WIDTH / width);
    const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 })).arrayBuffer());
    return `data:image/jpeg;base64,${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))}`;
  } catch {
    return undefined;
  }
}

const SHOW_MS = 1800;

/** Outlines an element of an earlier step again, for a moment. */
export async function highlight(tabId: number, ref: string): Promise<void> {
  const { frameId, local } = parseRef(ref);
  const target = frameId ? { tabId, frameIds: [frameId] } : { tabId };
  await chrome.scripting.executeScript({ target, func: targetsOf, args: [[local], true] });
  setTimeout(() => void chrome.scripting.executeScript({ target, func: unmarkTargets }).catch(() => {}), SHOW_MS);
}

/** Whether the tab's page has a form or a table, to suggest matching actions. */
export async function hintsOf(tabId: number): Promise<{ form: boolean; table: boolean }> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: pageShape });
  return res?.result ?? { form: false, table: false };
}
