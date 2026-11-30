import { expect, test } from "./fixtures";

test("Power tools: double and right click, drag, shortcuts, links, tables, element screenshot", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("power.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "#dbl" }, as: "dbl" },
    { tool: "browser_find", args: { query: "#card" }, as: "card" },
    { tool: "browser_find", args: { query: "#zone" }, as: "zone" },
    { tool: "browser_find", args: { query: "#slider" }, as: "slider" },
    { tool: "browser_find", args: { query: "#name" }, as: "name" },
    { tool: "browser_click", args: { ref: "$dbl", button: "double" } },
    { tool: "browser_click", args: { ref: "$dbl", button: "right" } },
    { tool: "browser_drag", args: { ref: "$card", toRef: "$zone" } },
    { tool: "browser_drag", args: { ref: "$slider", toRef: "$zone" } },
    { tool: "browser_type", args: { ref: "$name", text: "vecchio" } },
    { tool: "browser_press_key", args: { key: "a", modifiers: "Control" } },
    { tool: "browser_press_key", args: { key: "z" } },
    { tool: "browser_get_links" },
    { tool: "browser_get_tables" },
    { tool: "browser_screenshot", args: { ref: "$card" }, keepImage: true },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  const log = page.locator("#log");
  await expect(log).toContainText("doppio;");
  await expect(log).toContainText("destro;");
  await expect(log).toContainText("rilasciato scheda;");
  await expect(log).toContainText("puntatore;");
  await expect(page.locator("#name")).toHaveValue("z");
  expect(results.at(-3)!.text).toContain("Vai al modulo -> ");
  expect(results.at(-2)!.text).toContain("| Mela | 2 |");
  expect(results.at(-1)!.images?.[0]?.length).toBeGreaterThan(100);
});

test("Power tools: a prompt dialog opened by a click gets the armed answer", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("power.html");
  // Without a listener Playwright dismisses dialogs by itself.
  page.on("dialog", () => {});
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "#ask" }, as: "ask" },
    { tool: "browser_dialog", args: { action: "accept", text: "Ivan" } },
    { tool: "browser_click", args: { ref: "$ask" } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  await expect(page.locator("#log")).toContainText("risposta Ivan;");
});
