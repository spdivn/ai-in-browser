import { expect, tabIdOf, test } from "./fixtures";

test("assertions and the responsive pass", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("qa.html");
  await panel.allowFixtureSite();
  const width = () => page.evaluate(() => innerWidth);
  const before = await width();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_assert", args: { text: "QA", url: "qa.html" } },
    { tool: "browser_assert", args: { text: "non c'è", timeout: 1 }, continueOnError: true },
    { tool: "browser_responsive", args: { action: "save", name: "qa", widths: "375,900" } },
    { tool: "browser_responsive", args: { action: "compare", name: "qa", widths: "375,900" } },
    { tool: "browser_responsive", args: { action: "capture" }, keepImage: true },
  ]);
  expect(results[1], results[1]!.text).toMatchObject({ ok: true });
  expect(results[2]!.ok).toBe(false);
  expect(results[2]!.text).toContain("VERIFICA FALLITA");
  expect(results[3], results[3]!.text).toMatchObject({ ok: true });
  expect(results[4]!.text).toContain("375 px: 0%");
  expect(results[4]!.text).toContain("900 px: 0%");
  expect(results[5]!.images).toHaveLength(3);
  await expect.poll(width).toBe(before);
});

test("page errors are counted on the toolbar icon only when asked", async ({ ext, openSite }) => {
  const badge = (tabId: number) => ext.sw.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
  await ext.sw.evaluate(() => chrome.storage.local.set({ errorBadge: true }));
  await expect.poll(() => ext.sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length)).toBe(2);
  try {
    const { page } = await openSite("qa.html");
    const tabId = await tabIdOf(ext.sw, page.url());
    await page.evaluate(() => {
      setTimeout(() => {
        throw new Error("rotto");
      });
      void Promise.reject(new Error("anche"));
      console.error("e questo");
      document.body.appendChild(new Image()).src = "/manca.png";
    });
    // The fixture's own broken image is the fifth.
    await expect.poll(() => badge(tabId)).toBe("5");
    await page.reload();
    // A reload starts again: only the fixture's broken image.
    await expect.poll(() => badge(tabId)).toBe("1");
  } finally {
    await ext.sw.evaluate(() => chrome.storage.local.set({ errorBadge: false }));
  }
});

test("HAR export reloads the page and downloads its requests", async ({ panel, openSite }) => {
  const { page } = await openSite("qa.html");
  // The export reads the active tab: the site, not the panel.
  await page.bringToFront();
  const download = panel.page.waitForEvent("download");
  await panel.page.evaluate(() => document.getElementById("har-export")!.click());
  const file = await (await download).path();
  const { log } = JSON.parse(await (await import("node:fs/promises")).readFile(file, "utf8"));
  expect(
    log.entries.some((e: { request: { url: string }; response: { status: number } }) => e.request.url.endsWith("qa.html") && e.response.status === 200),
  ).toBe(true);
});
