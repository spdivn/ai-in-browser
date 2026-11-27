import { expect, test } from "./fixtures";

test("Auto: 'Consenti sempre' allowlists the site, the next action needs no card", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.setMode("auto");
  const click = [
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Invia" }, as: "send" },
    { tool: "browser_click", args: { ref: "$send" } },
  ];
  const first = await panel.send(click);
  await panel.cards.getByRole("button", { name: "Consenti sempre per questo sito" }).click();
  expect((await first.result()).every((r) => r.ok)).toBe(true);
  await expect(page.locator("#out")).toHaveText("Inviato: ");

  await panel.page.locator("[popovertarget=settings]").first().click();
  await expect(panel.page.locator("#allowlist")).toContainText("127.0.0.1");
  await panel.page.keyboard.press("Escape");

  await page.locator("#out").evaluate((el) => (el.textContent = ""));
  expect((await panel.run(click)).every((r) => r.ok)).toBe(true);
  await expect(page.locator("#out")).toHaveText("Inviato: ");
});
