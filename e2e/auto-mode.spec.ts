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

  const settings = await panel.openSettings("permissions");
  await expect(settings.locator("#allowlist")).toContainText("127.0.0.1");
  // The section is really on screen (text assertions alone pass on an invisible page).
  await expect(settings.locator("#settings-root")).toHaveCSS("opacity", "1");
  await expect(settings.locator("#allow-input")).toBeVisible();
  await panel.page.keyboard.press("Escape");

  await page.locator("#out").evaluate((el) => (el.textContent = ""));
  expect((await panel.run(click)).every((r) => r.ok)).toBe(true);
  await expect(page.locator("#out")).toHaveText("Inviato: ");
});
