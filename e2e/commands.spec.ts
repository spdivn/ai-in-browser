import { expect, test } from "./fixtures";

test("Commands: the menu lists Copilot's commands without the blocked ones, runs a command and refuses a blocked one", async ({ panel, ext }) => {
  await ext.sw.evaluate(() => chrome.storage.local.set({ savedPrompts: [] }));
  const input = panel.page.locator("#input");
  await input.fill("/");
  const names = panel.page.locator("#slash-list li .cmd-name");
  await expect(names).toHaveText(["/usage", "/model", "/superpowers:brainstorming"]);

  await input.fill("/us");
  await input.press("Enter");
  await expect(input).toHaveValue("/usage ");
  await input.press("Enter");
  await expect(panel.page.locator(".msg.agent").last()).toHaveText(/Session Usage: 0 premium requests/);

  await input.fill("/allow-all on");
  await input.press("Enter");
  await expect(panel.page.locator(".msg.notice.error").last()).toContainText("Comando non disponibile nel pannello: /allow-all");
});
