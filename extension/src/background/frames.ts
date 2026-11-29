/** Elements inside iframes have refs prefixed with the frame: f3e12. Plain e12 is the top page. */
const REF = /^(?:f(\d+))?(e\d+)$/;

/** Splits a ref such as "f3e12" into the frame number and the element's ref inside it. */
export function parseRef(ref: unknown): { frameId: number; local: string } {
  const m = REF.exec(String(ref));
  return m ? { frameId: Number(m[1] ?? 0), local: m[2]! } : { frameId: 0, local: String(ref) };
}

/** The refs a tool call points at. */
export function refsOf(args: Record<string, unknown>): string[] {
  const fields = Array.isArray(args.fields) ? (args.fields as { ref?: unknown }[]) : [];
  return [args.ref, args.toRef, ...fields.map((f) => f?.ref)].filter((r): r is string => typeof r === "string");
}

/** Adds the frame to the refs of a page script's output (labels are quoted, so only real refs start a line). */
export const prefixRefs = (output: string, frameId: number): string => output.replace(/^\[(e\d+)\]/gm, `[f${frameId}$1]`);

export const FRAME_GONE = "Frame non più disponibile: richiama browser_read_page.";

/** The address a frame answers for: about:blank and srcdoc frames belong to their page. */
export async function frameLocation(tabId: number, frameId: number, pageUrl: string | undefined): Promise<string | undefined> {
  const results = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: frameUrl }).catch(() => []);
  const url = results[0]?.result;
  if (!url) throw new Error(FRAME_GONE);
  return url.startsWith("about:") ? pageUrl : url;
}

// Serialized into the page: no references to this module.
export function frameUrl(): string {
  return location.href;
}
