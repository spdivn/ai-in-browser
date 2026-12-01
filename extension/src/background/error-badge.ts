/** A red count on the toolbar icon for the tabs whose page threw. Off unless the user turns it on. */
import { t } from "../i18n";
import { PRODUCT_NAME } from "../../../shared/constants";

const MATCHES = ["http://*/*", "https://*/*"];
const SCRIPTS: chrome.scripting.RegisteredContentScript[] = [
  { id: "cib-error-watch", js: ["error-watch.js"], matches: MATCHES, runAt: "document_start", world: "MAIN" },
  { id: "cib-error-relay", js: ["error-relay.js"], matches: MATCHES, runAt: "document_start" },
];
const counts = new Map<number, number>();

/** Registers or removes the error watching scripts, following the user's setting. */
export async function syncErrorWatch(on: boolean): Promise<void> {
  const ids = SCRIPTS.map((s) => s.id);
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (on && !registered.length) await chrome.scripting.registerContentScripts(SCRIPTS);
  if (!on) {
    if (registered.length) await chrome.scripting.unregisterContentScripts({ ids });
    for (const tabId of [...counts.keys()]) clearErrors(tabId);
  }
}

/** Runs a toolbar call whose failure does not matter (the tab may be gone). */
const quietly = (p: Promise<unknown> | undefined) => void p?.catch(() => {});

/** Shows a tab's error count on the toolbar icon. */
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

/** Shows or hides all error counts, to make room for other uses of the badge. */
export function showErrors(show: boolean): void {
  for (const tabId of counts.keys()) (show ? paint : unpaint)(tabId);
}

/** Forgets a tab's errors and removes its badge. */
export function clearErrors(tabId: number): void {
  if (!counts.delete(tabId)) return;
  unpaint(tabId);
  quietly(chrome.action.setTitle({ tabId, title: PRODUCT_NAME }));
}
