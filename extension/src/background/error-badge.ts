/** A red count on the toolbar icon for the tabs whose page threw. Off unless the user turns it on. */
import { t } from "../i18n";

const MATCHES = ["http://*/*", "https://*/*"];
const SCRIPTS: chrome.scripting.RegisteredContentScript[] = [
  { id: "cib-error-watch", js: ["error-watch.js"], matches: MATCHES, runAt: "document_start", world: "MAIN" },
  { id: "cib-error-relay", js: ["error-relay.js"], matches: MATCHES, runAt: "document_start" },
];
const counts = new Map<number, number>();

export async function syncErrorWatch(on: boolean): Promise<void> {
  const ids = SCRIPTS.map((s) => s.id);
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (on && !registered.length) await chrome.scripting.registerContentScripts(SCRIPTS);
  if (!on) {
    if (registered.length) await chrome.scripting.unregisterContentScripts({ ids });
    for (const tabId of [...counts.keys()]) clearErrors(tabId);
  }
}

const quietly = (p: Promise<unknown> | undefined) => void p?.catch(() => {});

function paint(tabId: number): void {
  quietly(chrome.action.setBadgeBackgroundColor({ tabId, color: "#c42b1c" }));
  quietly(chrome.action.setBadgeText({ tabId, text: String(counts.get(tabId)) }));
  quietly(chrome.action.setTitle({ tabId, title: t("badge.errors", { n: String(counts.get(tabId)) }) }));
}

/** Without a text the tab goes back to the badge shared by all tabs. */
const unpaint = (tabId: number) => quietly(chrome.action.setBadgeText({ tabId }));

/** `busy`: the badge is saying that a confirmation waits, which matters more. */
export function pageError(tabId: number, busy: boolean): void {
  counts.set(tabId, (counts.get(tabId) ?? 0) + 1);
  if (!busy) paint(tabId);
}

export function showErrors(show: boolean): void {
  for (const tabId of counts.keys()) (show ? paint : unpaint)(tabId);
}

export function clearErrors(tabId: number): void {
  if (!counts.delete(tabId)) return;
  unpaint(tabId);
  quietly(chrome.action.setTitle({ tabId, title: "Copilot in Browser" }));
}
