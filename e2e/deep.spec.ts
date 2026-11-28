import { expect, tabIdOf, test } from "./fixtures";

test("Shadow DOM: its text and elements are read and used", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("shadow.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_get_page_text" },
    { tool: "browser_read_page" },
    { tool: "browser_find", args: { query: "input" }, as: "name" },
    { tool: "browser_find", args: { query: "Salva shadow" }, as: "save" },
    { tool: "browser_type", args: { ref: "$name", text: "Ivan" } },
    { tool: "browser_click", args: { ref: "$save" } },
    { tool: "browser_wait_for", args: { text: "Testo nascosto" } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(results[1]!.text).toContain("Testo nascosto nello shadow");
  expect(results[2]!.text).toContain('textbox "Nome shadow"');
  await expect(page.locator("#log")).toHaveText("salvato Ivan");
});

test("A tab opened by a click is reported and joins AI Pilot", async ({ panel, ext, openSite }) => {
  const { tabId } = await openSite("shadow.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Apri modulo" }, as: "link" },
    { tool: "browser_click", args: { ref: "$link" } },
  ]);
  expect(results[2]!.text).toContain("Si è aperta la tab");
  const opened = await tabIdOf(ext.sw, `${ext.baseUrl}/form.html`);
  const [from, to] = await ext.sw.evaluate(async (ids) => Promise.all(ids.map(async (id) => (await chrome.tabs.get(id)).groupId)), [tabId, opened]);
  expect(to).toBe(from);
  expect(to).toBeGreaterThan(-1);
});
