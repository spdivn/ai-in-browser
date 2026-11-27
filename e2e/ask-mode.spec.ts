import { expect, test } from "./fixtures";

test("Chiedi: type and click run after Consenti", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.setMode("ask");
  const run = await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "#name" }, as: "name" },
    { tool: "browser_type", args: { ref: "$name", text: "Ivan" } },
    { tool: "browser_find", args: { query: "Invia" }, as: "send" },
    { tool: "browser_click", args: { ref: "$send" } },
  ]);
  for (let i = 0; i < 2; i++) {
    await expect(panel.cards).toHaveCount(1);
    await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
  }
  const results = await run.result();
  expect(results.map((r) => r.ok)).toEqual([true, true, true, true, true]);
  await expect(page.locator("#out")).toHaveText("Inviato: Ivan");
});

test("Chiedi: Nega refuses the action and leaves the page unchanged", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.setMode("ask");
  const run = await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Invia" }, as: "send" },
    { tool: "browser_click", args: { ref: "$send" } },
  ]);
  await panel.cards.getByRole("button", { name: "Nega" }).click();
  const results = await run.result();
  expect(results[2].ok).toBe(false);
  await expect(page.locator("#out")).toHaveText("");
});
