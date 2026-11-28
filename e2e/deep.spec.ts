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

test("Iframes: their elements are listed and used, under the frame's own site permissions", async ({ panel, ext, openSite }) => {
  const { page, tabId } = await openSite("frames.html");
  await expect(page.frameLocator("#cross").locator("input").first()).toBeVisible();
  await panel.allowFixtureSite();
  const first = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_read_page" },
    { tool: "browser_find", args: { query: "Bottone interno" }, as: "inner" },
    { tool: "browser_click", args: { ref: "$inner" } },
    { tool: "browser_find", args: { query: "input" }, as: "field" },
  ]);
  for (const r of first) expect(r, r.text).toMatchObject({ ok: true });
  expect(first[1]!.text).toMatch(/--- iframe http:\/\/localhost.*\n(.*\n)*?\[f\d+e\d+\] textbox/);
  await expect(page.locator("#log")).toHaveText("srcdoc;");

  // Only 127.0.0.1 is allowlisted: typing into the localhost frame asks, naming that host.
  const pending = await panel.send([
    { tool: "browser_find", args: { query: "input" }, as: "field" },
    { tool: "browser_type", args: { ref: "$field", text: "dal frame" } },
  ]);
  await expect(panel.cards).toContainText("localhost");
  await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
  for (const r of await pending.result()) expect(r, r.text).toMatchObject({ ok: true });
  await expect(page.frameLocator("#cross").locator("input").first()).toHaveValue("dal frame");

  // An excluded frame is neither listed nor reachable.
  await ext.sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "ask", allowlist: [], blocklist: ["localhost"] } }));
  const last = await panel.run([{ tool: "browser_read_page" }]);
  expect(last[0]!.text).not.toContain("localhost");
});
