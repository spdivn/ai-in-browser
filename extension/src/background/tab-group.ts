/** Every tab Copilot opens or works on is gathered in one tab group per window. */
export const GROUP_TITLE = "AI Pilot";
const NO_GROUP = -1;

// Serialized: two tabs joining at once must not create two groups.
let chain: Promise<unknown> = Promise.resolve();

/** Puts a tab in the "AI Pilot" group of its window, creating the group if needed. */
async function join(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  // Grouping a pinned tab would unpin it.
  if (tab.pinned) return;
  const groups = await chrome.tabGroups.query({ windowId: tab.windowId });
  const group = groups.find((g) => g.title === GROUP_TITLE);
  if (group) {
    if ((tab.groupId ?? NO_GROUP) !== group.id) await chrome.tabs.group({ tabIds: tabId, groupId: group.id });
    return;
  }
  const groupId = await chrome.tabs.group({ tabIds: tabId, createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: "purple" });
}

/** Never fails: some windows (apps, popups) have no groups, and the tool must work anyway. The tab is not activated. */
export function joinGroup(tabId: number | undefined): Promise<void> {
  if (tabId === undefined) return Promise.resolve();
  const run = chain.then(() => join(tabId)).catch((e) => console.warn("Tab non raggruppata", e));
  chain = run;
  return run;
}
