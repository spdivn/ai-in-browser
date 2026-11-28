import { expect, tabIdOf, test } from "./fixtures";

test("Tab group: the tabs Copilot uses or opens are gathered in AI Pilot, without being activated", async ({ panel, ext, openSite }) => {
  const used = await openSite("form.html");
  const other = await openSite("scroll.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId: used.tabId } },
    { tool: "browser_get_page_text" },
    { tool: "browser_tab_new", args: { url: `${ext.baseUrl}/tools.html` } },
    { tool: "browser_click", args: { ref: "e999" }, continueOnError: true },
  ]);
  expect(results[2]).toMatchObject({ ok: true });
  const opened = await tabIdOf(ext.sw, `${ext.baseUrl}/tools.html`);
  const state = await ext.sw.evaluate(
    async (ids) => {
      const tabs = await Promise.all(ids.map((id) => chrome.tabs.get(id)));
      const groups = await chrome.tabGroups.query({ title: "AI Pilot" });
      return { groups: groups.map((g) => g.id), groupIds: tabs.map((t) => t.groupId), active: tabs.map((t) => t.active) };
    },
    [used.tabId, opened, other.tabId],
  );
  expect(state.groups).toHaveLength(1);
  expect(state.groupIds).toEqual([state.groups[0], state.groups[0], -1]);
  expect(state.active.slice(0, 2)).toEqual([false, false]);
});
