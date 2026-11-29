/** Records what the user does in one tab, across its page loads. */
import { recordUser } from "./record-page";
import { testFile } from "./recording";

const MAX_LINES = 500;

let tabId: number | undefined;
let startUrl: string | undefined;
let lines: string[] = [];

export const recordingTab = (): number | undefined => tabId;

const inject = (tab: number, on: boolean) => chrome.scripting.executeScript({ target: { tabId: tab }, func: recordUser, args: [on] });

export async function startRecording(tab: number, url: string | undefined): Promise<void> {
  await inject(tab, true);
  tabId = tab;
  startUrl = url;
  lines = [];
}

/** The page changed: listen again, unless it went somewhere that must be left alone. */
export async function pageLoaded(tab: number, url: string | undefined, excluded: (url?: string) => boolean): Promise<void> {
  if (tab !== tabId || excluded(url)) return;
  await inject(tab, true).catch(() => {});
}

export function addLine(tab: number | undefined, line: string): void {
  if (tab !== tabId || tabId === undefined || lines.length >= MAX_LINES) return;
  lines.push(line.slice(0, 2000));
}

/** Stops and returns the spec; empty when nothing was done. */
export async function stopRecording(): Promise<string> {
  const tab = tabId;
  tabId = undefined;
  if (tab !== undefined) await inject(tab, false).catch(() => {});
  return lines.length ? testFile(lines, startUrl) : "";
}
