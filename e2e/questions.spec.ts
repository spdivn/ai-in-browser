import { expect, test } from "./fixtures";

test("Questions: Copilot's forms show up in the chat and the answers reach it", async ({ panel }) => {
  const page = panel.page;
  await expect(page.locator("#status")).toHaveText("Pronto", { timeout: 15_000 });
  await page.locator("#input").fill("ASK");
  await page.locator("#input").press("Enter");

  const card = page.locator("#requests .card.question:not(.leaving)");
  await expect(card.locator(".text")).toHaveText("❓ Which city?");
  await card.getByRole("button", { name: "Roma" }).click();

  await expect(card.locator(".text")).toHaveText("❓ Details?");
  await card.getByRole("textbox", { name: "Name" }).fill("Ada");
  await card.getByRole("textbox", { name: "Name" }).press("Enter");

  await expect(page.locator(".msg.agent").last()).toContainText(
    'ANSWERS [{"action":"accept","content":{"city":"Roma"}},{"action":"accept","content":{"name":"Ada"}}]',
  );
  await expect(page.locator(".msg.notice", { hasText: "Which city?" }).last()).toContainText("Roma");
});
