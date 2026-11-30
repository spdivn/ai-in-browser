import { expect, test } from "./fixtures";

test("Allow for this answer: one card covers the site until the answer ends", async ({ panel, openSite }) => {
  const { tabId } = await openSite("form.html");
  const steps = [
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_scroll", args: { direction: "down" } },
    { tool: "browser_scroll", args: { direction: "up" } },
  ];
  const first = await panel.send(steps);
  await panel.cards.getByRole("button", { name: "Consenti per questa risposta" }).click();
  for (const r of await first.result()) expect(r, r.text).toMatchObject({ ok: true });

  // The next answer asks again.
  const second = await panel.send(steps.slice(0, 2));
  await panel.cards.getByRole("button", { name: "Nega" }).click();
  expect((await second.result())[1]).toMatchObject({ ok: false });
});

test("Excluded sites are not attached to a prompt either", async ({ panel, ext, openSite }) => {
  const { page } = await openSite("form.html");
  await ext.sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "ask", allowlist: [], blocklist: ["127.0.0.1"] } }));
  await page.bringToFront();
  await panel.page.locator("#more").click();
  await panel.page.locator("#attach").check();
  await panel.page.keyboard.press("Escape");
  await panel.page.fill("#input", "ciao");
  await panel.page.press("#input", "Enter");
  await expect(panel.page.locator("#messages .msg.notice.error")).toContainText("Sito escluso");
});
