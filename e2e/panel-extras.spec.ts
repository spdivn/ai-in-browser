import { expect, test } from "./fixtures";

test("Panel extras: a picture on the confirmation, the step shown again, the chat exported as a test", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.setMode("ask");
  // The picture is only taken of the tab on screen.
  await page.bringToFront();
  const pending = await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "#name" }, as: "name" },
    { tool: "browser_type", args: { ref: "$name", text: "Ada" } },
  ]);
  await expect(panel.cards.locator("img.card-preview")).toHaveAttribute("src", /^data:image\/jpeg;base64,/);
  await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
  expect((await pending.result()).every((r) => r.ok)).toBe(true);

  await panel.page.locator(".steps summary").last().click();
  await panel.page.locator("button.step-row", { hasText: "Digitazione" }).last().click();
  await expect(page.locator("cib-target")).toHaveCount(1);

  await panel.page.locator('[popovertarget="history"]').click();
  const download = panel.page.waitForEvent("download");
  await panel.page.locator("#chat-test").click();
  const stream = await (await download).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString()).toMatch(/await page\.get\w+\(.*\)\.fill\("Ada"\);/);
});

test("Context meter: shows Copilot's usage and offers to compact", async ({ panel }) => {
  await panel.page.locator("#input").fill("ciao contesto");
  await panel.page.locator("#input").press("Enter");
  await expect(panel.page.locator("#usage-text")).toHaveText("152k / 200k · 76%");
  await panel.page.locator("#usage").click();
  await expect(panel.page.locator("#usage-menu [data-command='/compact']")).toBeVisible();
  await panel.page.keyboard.press("Escape");
});

const downloadText = async (panelPage: import("@playwright/test").Page, click: () => Promise<void>) => {
  const download = panelPage.waitForEvent("download");
  await click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
};

test("QA: visual comparison, a bug report and the user's own actions as a test", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.allowFixtureSite();
  const results = await panel.runApproving([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_visual_diff", args: { action: "save", name: "form" } },
    { tool: "browser_visual_diff", args: { action: "compare", name: "form" } },
    { tool: "browser_evaluate", args: { code: "document.body.style.background = 'black'; 1" } },
    { tool: "browser_visual_diff", args: { action: "compare", name: "form" } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(results[2]!.text).toContain("0% di pixel diversi");
  expect(results[4]!.text).not.toContain("0% di pixel diversi (");

  await page.bringToFront();
  const history = panel.page.locator('[popovertarget="history"]');
  await history.click();
  const report = await downloadText(panel.page, () => panel.page.locator("#bug-report").click());
  expect(report).toContain("# Bug: Fixture form");
  expect(report).toContain("data:image/jpeg;base64,");

  await history.click();
  await panel.page.locator("#record-user").click();
  await expect(panel.page.locator("#record-banner")).toBeVisible();
  await page.locator("#name").fill("Ada");
  await page.locator("#name").blur();
  await page.getByText("Invia").click();
  const spec = await downloadText(panel.page, () => panel.page.locator("#record-stop").click());
  expect(spec).toMatch(/\.fill\("Ada"\);/);
  expect(spec).toMatch(/\.click\(\);/);
  await expect(panel.page.locator("#record-banner")).toBeHidden();
});
