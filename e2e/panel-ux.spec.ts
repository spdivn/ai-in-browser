import { expect, test } from "./fixtures";

test("Panel UX: answers can be copied, sent prompts recalled, and the selection menu is registered", async ({ panel, ext }) => {
  const { page } = panel;
  await ext.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.fill("#input", "ciao **mondo**");
  await page.press("#input", "Enter");
  const answer = page.locator(".msg.agent").last();
  await expect(answer).toHaveText("ECHO ciao mondo");

  await answer.hover();
  const copy = answer.locator(".msg-actions .copy");
  await copy.click();
  await expect(copy).toHaveAttribute("data-label", "Copiato");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("ECHO ciao **mondo**");

  await expect(page.locator("#input")).toHaveValue("");
  await page.focus("#input");
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("#input")).toHaveValue("ciao **mondo**");

  const menu = await ext.sw.evaluate(
    () => new Promise<string>((r) => chrome.contextMenus.update("ask-selection", {}, () => r(chrome.runtime.lastError?.message ?? "ok"))),
  );
  expect(menu).toBe("ok");
});
