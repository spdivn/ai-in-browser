import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "./fixtures";

test("Selected page text: the button next to it attaches it to the prompt", async ({ panel, ext, openSite }) => {
  const { page } = await openSite("form.html");
  await page.bringToFront();
  const heading = page.locator("h1");
  const host = page.locator("cib-selection");
  // A real selection by the user: a triple click on the heading.
  await heading.click({ clickCount: 3 });
  await expect(host).toHaveCount(1);
  const box = (await host.boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await expect(host).toHaveCount(0);
  await expect(panel.page.locator("#mentions .snippet")).toContainText("Contatti");

  await panel.page.fill("#input", "cos'è?");
  await panel.page.press("#input", "Enter");
  await expect(panel.page.locator(".msg.agent").last()).toContainText("ECHO cos'è?");
  expect(readFileSync(join(dirname(ext.resultsFile), "fake-copilot-history.jsonl"), "utf8")).toContain("> Contatti");

  // Turned off, no button.
  await ext.sw.evaluate(() => chrome.storage.local.set({ selectionButton: false }));
  await page.locator("p#out").evaluate((p) => (p.textContent = "altro testo"));
  await page.locator("p#out").click({ clickCount: 3 });
  await page.waitForTimeout(200);
  await expect(host).toHaveCount(0);
  await ext.sw.evaluate(() => chrome.storage.local.set({ selectionButton: true }));
});

test("Text selected inside a field, as in an inline title editor, gets the button too; passwords never", async ({ panel, openSite }) => {
  const { page } = await openSite("form.html");
  await page.bringToFront();
  const host = page.locator("cib-selection");
  const area = page.locator('textarea[name="msg"]');
  await area.fill("verifica");
  await area.dblclick({ position: { x: 15, y: 8 } });
  await expect(host).toHaveCount(1);
  const box = (await host.boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await expect(panel.page.locator("#mentions .snippet")).toContainText("verifica");
  await page.locator('input[type="password"]').dblclick();
  await page.waitForTimeout(300);
  await expect(host).toHaveCount(0);
});
