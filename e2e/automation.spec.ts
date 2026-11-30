import { expect, test } from "./fixtures";

test("Automation: finished tool calls land in the activity log, saved prompts expand when sent", async ({ panel, ext, openSite }) => {
  const { tabId } = await openSite("form.html");
  await ext.sw.evaluate(() => chrome.storage.local.set({ activityLog: [], savedPrompts: [{ name: "saluta", text: "Saluta" }] }));
  const results = await panel.run([{ tool: "browser_tab_select", args: { tabId } }]);
  expect(results[0]).toMatchObject({ ok: true });
  const settings = await panel.openSettings("log");
  await expect(settings.locator("#activity-log li").first()).toContainText("✔ browser_tab_select · 127.0.0.1");

  await panel.page.fill("#input", "/saluta in italiano");
  await panel.page.press("#input", "Enter");
  const answer = panel.page.locator(".msg.agent").last();
  await expect(answer).toContainText("ECHO Saluta");
  expect(await answer.innerText()).toBe("ECHO Saluta\n\nin italiano");
});
