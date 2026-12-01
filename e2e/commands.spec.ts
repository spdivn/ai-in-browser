import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./fixtures";

test("Commands: the menu lists Copilot's commands without the blocked ones, runs a command and refuses a blocked one", async ({ panel, ext }) => {
  await ext.sw.evaluate(() => chrome.storage.local.set({ savedPrompts: [] }));
  const input = panel.page.locator("#input");
  await input.fill("/");
  const names = panel.page.locator("#slash-list li .cmd-name");
  await expect(names).toHaveText(["/usage", "/model", "/rename", "/superpowers:brainstorming", "/folder"]);

  await input.fill("/us");
  await input.press("Enter");
  await expect(input).toHaveValue("/usage ");
  await input.press("Enter");
  await expect(panel.page.locator(".msg.agent").last()).toHaveText(/Session Usage: 0 premium requests/);

  await input.fill("/allow-all on");
  await input.press("Enter");
  await expect(panel.page.locator(".msg.notice.error").last()).toContainText("Comando non disponibile nel pannello: /allow-all");
});

test("Commands: /folder opens a local folder as a chip, refuses a missing one and closes from the chip", async ({ panel, ext }) => {
  const page = panel.page;
  const input = page.locator("#input");
  const chip = page.locator("#folder-chip");
  await expect(page.locator("#status")).toHaveText("Pronto", { timeout: 15_000 });
  fs.mkdirSync(path.join(ext.home, "sito"), { recursive: true });

  await input.fill("/folder ~/sito");
  await input.press("Enter");
  await expect(chip).toHaveText("📁 sito ✕", { timeout: 15_000 });
  await expect(chip).toHaveAttribute("title", new RegExp(`${path.join(ext.home, "sito")}`));
  await expect(page.locator(".msg.user", { hasText: "/folder" })).toHaveCount(0);

  await input.fill("/folder ~/manca");
  await input.press("Enter");
  await expect(page.locator(".msg.notice.error").last()).toContainText("Cartella non trovata", { timeout: 15_000 });
  await expect(chip).toBeHidden();
  await expect.poll(() => ext.sw.evaluate(() => chrome.storage.local.get("folder"))).toEqual({});

  await input.fill("/folder ~/sito");
  await input.press("Enter");
  await expect(chip).toBeVisible({ timeout: 15_000 });
  await chip.click();
  await expect(chip).toBeHidden({ timeout: 15_000 });
  await expect(page.locator(".msg.notice").last()).toContainText("Cartella chiusa");
});

test("Commands: /model is picked from a list floating over the chat, without reaching Copilot", async ({ panel }) => {
  const page = panel.page;
  const input = page.locator("#input");
  await expect(page.locator("#status")).toHaveText("Pronto", { timeout: 15_000 });
  const top = (await page.locator("#composer").boundingBox())!.y;
  await input.fill("/model");
  await expect(page.locator("#slash-list")).toBeVisible();
  expect((await page.locator("#composer").boundingBox())!.y).toBe(top);

  await input.press("Enter");
  await expect(input).toHaveValue("/model ");
  const choices = page.locator('#slash-list li[data-kind="arg"]');
  await expect(choices.first()).toBeVisible();
  const name = await choices.last().locator(".cmd-name").textContent();
  await choices.last().click();
  await expect(page.locator(".msg.notice").last()).toHaveText(`Modello: ${name}`);
  await expect(input).toHaveValue("");
  await expect(page.locator(".msg.user", { hasText: "/folder" })).toHaveCount(0);
});

test("Settings: opening all settings closes the quick ones", async ({ panel, ext }) => {
  await panel.page.locator('[popovertarget="settings"]').click();
  await expect(panel.page.locator("#settings")).toBeVisible();
  const opened = ext.context.waitForEvent("page");
  await panel.page.locator("#open-settings").click();
  await (await opened).close();
  await expect(panel.page.locator("#settings")).toBeHidden();
});

test("Commands: /rename waits for the name, then renames the chat too", async ({ panel }) => {
  const page = panel.page;
  const input = page.locator("#input");
  await expect(page.locator("#status")).toHaveText("Pronto", { timeout: 15_000 });
  await input.fill("/rename");
  await input.press("Enter");
  await expect(input).toHaveValue("/rename ");
  await expect(page.locator('#slash-list li[data-kind="hint"]')).toContainText("Scrivi il nuovo nome");
  await input.pressSequentially("Spesa");
  await input.press("Enter");
  await expect(page.locator("#chat-title")).toHaveText("Spesa");
});
