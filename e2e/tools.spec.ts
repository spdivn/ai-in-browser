import { expect, test } from "./fixtures";

test("hover opens a CSS menu and wait_for sees asynchronous content", async ({ panel, openSite }) => {
  const { tabId } = await openSite("tools.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Menu" }, as: "menu" },
    { tool: "browser_hover", args: { ref: "$menu" } },
    { tool: "browser_wait_for", args: { text: "Voce segreta", timeout: 3 } },
    { tool: "browser_find", args: { query: "Carica" }, as: "load" },
    { tool: "browser_click", args: { ref: "$load" } },
    { tool: "browser_wait_for", args: { text: "Caricamento completato", timeout: 5 } },
    { tool: "browser_navigate", args: { url: "reload" } },
    { tool: "browser_wait_for", args: { text: "Caricamento completato", state: "gone", timeout: 3 } },
  ]);
  expect(results.map((r) => r.ok)).toEqual(Array(9).fill(true));
  expect(results[3].text).toContain("Trovato");
});

test("a click that loads another page says so", async ({ panel, openSite }) => {
  const { tabId } = await openSite("tools.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Vai al modulo" }, as: "link" },
    { tool: "browser_click", args: { ref: "$link" } },
  ]);
  expect(results[2].text).toContain("La pagina è cambiata: Fixture form");
});

test("fill_form fills several fields with one confirmation card", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.setMode("ask");
  const pending = await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "#name" }, as: "name" },
    { tool: "browser_find", args: { query: "textarea" }, as: "msg" },
    {
      tool: "browser_fill_form",
      args: {
        fields: [
          { ref: "$name", value: "Ivan" },
          { ref: "$msg", value: "ciao" },
        ],
      },
    },
  ]);
  await expect(panel.cards).toHaveCount(1);
  await expect(panel.cards).toContainText('"Ivan"');
  await expect(panel.cards).toContainText('"ciao"');
  await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
  expect((await pending.result()).every((r) => r.ok)).toBe(true);
  await expect(page.locator("#name")).toHaveValue("Ivan");
  await expect(page.locator("textarea")).toHaveValue("ciao");
});

test("Tutto asks once in the panel, then runs everything without cards", async ({ panel, openSite }) => {
  const { tabId } = await openSite("form.html");
  await panel.page.locator("#mode label", { hasText: "Tutto" }).click();
  await expect(panel.page.locator("#all-dialog")).toBeVisible();
  await panel.page.locator("#all-confirm").click();
  await expect(panel.page.locator("#all-warning")).toBeVisible();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_evaluate", args: { code: "6 * 7" } },
  ]);
  expect(results[1]).toMatchObject({ ok: true, text: expect.stringContaining("42") });
  await expect(panel.cards).toHaveCount(0);
  await panel.page.locator("#all-off").click();
  await expect(panel.page.locator('#mode input[value="ask"]')).toBeChecked();
});
