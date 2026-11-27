import { expect, test } from "./fixtures";

test("Lettura: actions are refused, reads still work", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.setMode("readonly");
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Invia" }, as: "send" },
    { tool: "browser_click", args: { ref: "$send" } },
  ]);
  expect(results.slice(0, 2).every((r) => r.ok)).toBe(true);
  expect(results[2]).toMatchObject({ ok: false, text: expect.stringContaining("sola lettura") });
  await expect(panel.cards).toHaveCount(0);
  await expect(page.locator("#out")).toHaveText("");
});
