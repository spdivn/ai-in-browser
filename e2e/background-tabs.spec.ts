import { expect, test } from "./fixtures";

test("tab_new works in the background without changing the active tabs", async ({ panel, ext }) => {
  const activeTabs = () => ext.sw.evaluate(async () => (await chrome.tabs.query({ active: true })).map((t) => t.id).sort());
  const before = await activeTabs();
  await panel.allowFixtureSite();
  const results = await panel.run([{ tool: "browser_tab_new", args: { url: `${ext.baseUrl}/form.html` } }, { tool: "browser_get_page_text" }]);
  expect(results.every((r) => r.ok)).toBe(true);
  expect(results[1].text).toContain("Contatti");
  expect(await activeTabs()).toEqual(before);
});
