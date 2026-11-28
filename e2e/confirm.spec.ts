import { expect, test } from "./fixtures";

test("Confirmations name and outline the element; the chat keeps the steps", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  const pending = await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Invia" }, as: "send" },
    { tool: "browser_click", args: { ref: "$send" } },
  ]);
  await expect(panel.cards).toContainText("«Invia»");
  await expect(page.locator("cib-target")).toHaveCount(1);
  await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
  for (const r of await pending.result()) expect(r, r.text).toMatchObject({ ok: true });
  await expect(page.locator("cib-target")).toHaveCount(0);
  await expect(panel.page.locator(".steps summary").last()).toContainText("Passi nel browser:");
  await panel.page.locator(".steps summary").last().click();
  await expect(panel.page.locator(".steps").last().locator("li").last()).toContainText("✔ Clic «Invia» · 127.0.0.1");
});

test("Stop on the page interrupts Copilot, and the chat can be saved as a prompt", async ({ panel, ext, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.allowFixtureSite();
  await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_wait_for", args: { text: "non arriverà mai", timeout: 4 }, continueOnError: true },
    { tool: "browser_scroll", args: { direction: "down" }, continueOnError: true },
  ]);
  await page.locator("cib-agent-overlay .stop").click();
  await expect(panel.page.locator("#messages")).toContainText("Interrotto dalla pagina.");
  await expect(panel.page.locator("#status")).toHaveText("Pronto", { timeout: 15_000 });

  await panel.page.locator('[popovertarget="history"]').click();
  await panel.page.locator("#chat-prompt").click();
  await panel.page.fill("#chat-prompt-name", "flusso");
  await panel.page.press("#chat-prompt-name", "Enter");
  await expect
    .poll(async () => (await ext.sw.evaluate(() => chrome.storage.local.get("savedPrompts"))).savedPrompts)
    .toEqual(expect.arrayContaining([expect.objectContaining({ name: "flusso" })]));
});
