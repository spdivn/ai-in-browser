import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "./fixtures";

test("Context: an @ tab and the instructions travel with the prompt, variables are filled", async ({ panel, ext, openSite }) => {
  const { page } = await openSite("form.html");
  await ext.sw.evaluate(() =>
    chrome.storage.local.set({ instructions: { global: "SII BREVE", sites: [] }, savedPrompts: [{ name: "dove", text: "Sei su {{url}}" }] }),
  );
  await panel.page.fill("#input", "guarda @form");
  await expect(panel.page.locator('#slash-list li[data-kind="tab"]')).toHaveCount(1);
  await panel.page.press("#input", "Enter");
  await expect(panel.page.locator("#mentions li")).toContainText("@");
  await expect(panel.page.locator("#input")).toHaveValue("guarda ");
  await panel.page.press("#input", "Enter");
  await expect(panel.page.locator(".msg.agent").last()).toContainText("ECHO guarda");
  await expect(panel.page.locator("#mentions li")).toHaveCount(0);
  // The fake Copilot records every text block it received.
  const received = () => readFileSync(join(dirname(ext.resultsFile), "fake-copilot-history.jsonl"), "utf8");
  expect(received()).toContain("SII BREVE");
  expect(received()).toContain(`URL: ${ext.baseUrl}/form.html`);

  await page.bringToFront();
  await panel.page.fill("#input", "/dove");
  await panel.page.press("#input", "Escape");
  await panel.page.press("#input", "Enter");
  await expect(panel.page.locator(".msg.agent").last()).toContainText(`ECHO Sei su ${ext.baseUrl}/form.html`);
});

test("Context: the element picker attaches the clicked element as a chip", async ({ panel, openSite }) => {
  const { page } = await openSite("power.html");
  await page.bringToFront();
  await panel.page.locator("#pick").dispatchEvent("click");
  await expect(page.getByText("Clicca un elemento per Copilot")).toBeVisible();
  await page.locator("#dbl").click();
  await expect(panel.page.locator("#mentions .snippet")).toContainText("⌖ ");
  await expect(panel.page.locator("#input")).toHaveValue("");
  await expect(page.locator("#log")).toHaveText("");
});
