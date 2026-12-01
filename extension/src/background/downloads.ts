import { t } from "../i18n";
import { redactText } from "./redact";

/** Only downloads of the current chat are visible: the older history is the user's business. */
let since = Date.now();
/** Marks the moment from which downloads belong to the current session. */
export const markDownloadsStart = (): void => void (since = Date.now());

const POLL_MS = 250;
/** The host name of an address, if it has one. */
const hostOf = (url: string | undefined): string | undefined => {
  try {
    return new URL(url!).hostname || undefined;
  } catch {
    return undefined;
  }
};

/** Downloads started by the tab's site since the chat began; with `seconds`, waits for one to finish. */
export async function downloadsOf(tabId: number, seconds: number, excluded: (url?: string) => boolean): Promise<string> {
  const site = hostOf((await chrome.tabs.get(tabId)).url);
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const items = await chrome.downloads.search({ startedAfter: new Date(since).toISOString(), orderBy: ["-startTime"], limit: 20 });
    const own = items.filter(
      (d) => !excluded(d.finalUrl) && !excluded(d.referrer) && [d.referrer, d.url, d.finalUrl].some((u) => !!site && hostOf(u) === site),
    );
    if (own.some((d) => d.state !== "in_progress") || Date.now() >= deadline) {
      const lines = own.map((d) => {
        const name = d.filename.split(/[\\/]/).at(-1) || t("bg.dl.noName");
        const size = d.fileSize >= 0 ? d.fileSize : d.bytesReceived;
        return `${name} · ${d.state}${d.error ? ` (${d.error})` : ""} · ${t("bg.dl.bytes", { n: size })} · ${d.mime || t("bg.dl.unknownType")} · ${redactText(d.finalUrl).slice(0, 300)}`;
      });
      return lines.join("\n") || t("bg.dl.none");
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
