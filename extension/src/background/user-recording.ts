/** Records what the user does in one tab, across its page loads. */
import { frameUrl } from "./frames";
import { framePath } from "./qa-page";
import { recordUser } from "./record-page";
import { testFile } from "./recording";

const MAX_LINES = 500;

let tabId: number | undefined;
let startUrl: string | undefined;
let lines: string[] = [];

/** The tab whose actions are being recorded, if any. */
export const recordingTab = (): number | undefined => tabId;

type Excluded = (url?: string) => boolean;

/** Listens in the top frame and in every iframe of a site that may be touched. */
async function listen(tab: number, excluded: Excluded): Promise<void> {
  const frames = await chrome.scripting.executeScript({ target: { tabId: tab, allFrames: true }, func: frameUrl });
  for (const { frameId, result } of frames) {
    // The caller checked the page itself; about: frames belong to the document that made them.
    if (frameId && !(result && (result.startsWith("about:") || !excluded(result)))) continue;
    const target = { tabId: tab, frameIds: [frameId] };
    try {
      const [path] = await chrome.scripting.executeScript({ target, func: framePath });
      await chrome.scripting.executeScript({ target, func: recordUser, args: [true, path?.result ?? "page"] });
    } catch (e) {
      // A frame may vanish while we get to it; the page itself must work.
      if (!frameId) throw e;
    }
  }
}

/** Starts recording the user's actions on a tab and its frames. */
export async function startRecording(tab: number, url: string | undefined, excluded: Excluded): Promise<void> {
  // Set first: a frame that loads meanwhile must find the recording running.
  [tabId, startUrl, lines] = [tab, url, []];
  try {
    await listen(tab, excluded);
  } catch (e) {
    tabId = undefined;
    throw e;
  }
}

/** A page or one of its frames loaded: listen again, unless it went somewhere that must be left alone. */
export async function pageLoaded(tab: number, url: string | undefined, excluded: Excluded): Promise<void> {
  if (tab !== tabId || excluded(url)) return;
  await listen(tab, excluded).catch(() => {});
}

/** Adds one recorded line, if it comes from the recorded tab. */
export function addLine(tab: number | undefined, line: string): void {
  if (tab !== tabId || tabId === undefined || lines.length >= MAX_LINES) return;
  lines.push(line.slice(0, 2000));
}

/** Stops and returns the spec; empty when nothing was done. */
export async function stopRecording(): Promise<string> {
  const tab = tabId;
  tabId = undefined;
  if (tab !== undefined)
    await chrome.scripting.executeScript({ target: { tabId: tab, allFrames: true }, func: recordUser, args: [false, "page"] }).catch(() => {});
  return lines.length ? testFile(lines, startUrl) : "";
}
