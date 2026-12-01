import { expect, test } from "./fixtures";

test("browser_evaluate asks even in Auto on an allowed site, without 'Consenti sempre'", async ({ panel, openSite }) => {
  const { tabId } = await openSite("form.html");
  await panel.allowFixtureSite();
  const pending = await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_evaluate", args: { code: "1 + 1" } },
  ]);
  await expect(panel.cards).toHaveCount(1);
  await expect(panel.cards.getByRole("button", { name: "Consenti sempre per questo sito" })).toHaveCount(0);
  await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
  const results = await pending.result();
  expect(results[1]).toMatchObject({ ok: true, text: expect.stringContaining("2") });
});

test("with scripts turned off in the settings, browser_evaluate is refused without a card, even in Tutto", async ({ panel, openSite, ext }) => {
  const { tabId } = await openSite("form.html");
  await ext.sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "all", allowlist: [] }, scripts: false }));
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_evaluate", args: { code: "1 + 1" } },
  ]);
  expect(results[1]).toMatchObject({ ok: false, text: expect.stringContaining("Esecuzione di script disattivata") });
  await expect(panel.cards).toHaveCount(0);
});

test("page content comes back marked as untrusted", async ({ panel, openSite }) => {
  const { tabId } = await openSite("form.html");
  await panel.allowFixtureSite();
  const results = await panel.run([{ tool: "browser_tab_select", args: { tabId } }, { tool: "browser_get_page_text" }]);
  expect(results[1].text).toMatch(/<page_content>[\s\S]*Contatti[\s\S]*<\/page_content>/);
});

test("excluded sites are neither read nor listed", async ({ panel, openSite, ext }) => {
  const { tabId } = await openSite("form.html");
  await ext.sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "auto", allowlist: [], blocklist: ["127.0.0.1"] } }));
  const results = await panel.run([{ tool: "browser_tabs_list" }, { tool: "browser_tab_select", args: { tabId } }]);
  expect(results[0].text).toContain(`${tabId}\t(sito escluso)`);
  expect(results[0].text).not.toContain("Fixture form");
  expect(results[1]).toMatchObject({ ok: false, text: expect.stringContaining("Sito escluso") });
  await expect(panel.cards).toHaveCount(0);
});
