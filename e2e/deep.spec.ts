import { expect, tabIdOf, test } from "./fixtures";

test("Shadow DOM: its text and elements are read and used", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("shadow.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_get_page_text" },
    { tool: "browser_read_page" },
    { tool: "browser_find", args: { query: "input" }, as: "name" },
    { tool: "browser_find", args: { query: "Salva shadow" }, as: "save" },
    { tool: "browser_type", args: { ref: "$name", text: "Ivan" } },
    { tool: "browser_click", args: { ref: "$save" } },
    { tool: "browser_wait_for", args: { text: "Testo nascosto" } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(results[1]!.text).toContain("Testo nascosto nello shadow");
  expect(results[2]!.text).toContain('textbox "Nome shadow"');
  await expect(page.locator("#log")).toHaveText("salvato Ivan");
});

test("A tab opened by a click is reported and joins AI Pilot", async ({ panel, ext, openSite }) => {
  const { tabId } = await openSite("shadow.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Apri modulo" }, as: "link" },
    { tool: "browser_click", args: { ref: "$link" } },
  ]);
  expect(results[2]!.text).toContain("Si è aperta la tab");
  const opened = await tabIdOf(ext.sw, `${ext.baseUrl}/form.html`);
  const [from, to] = await ext.sw.evaluate(async (ids) => Promise.all(ids.map(async (id) => (await chrome.tabs.get(id)).groupId)), [tabId, opened]);
  expect(to).toBe(from);
  expect(to).toBeGreaterThan(-1);
});

test("Iframes: their elements are listed and used, under the frame's own site permissions", async ({ panel, ext, openSite }) => {
  const { page, tabId } = await openSite("frames.html");
  await expect(page.frameLocator("#cross").locator("input").first()).toBeVisible();
  await panel.allowFixtureSite();
  const first = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_read_page" },
    { tool: "browser_find", args: { query: "Bottone interno" }, as: "inner" },
    { tool: "browser_click", args: { ref: "$inner" } },
    { tool: "browser_find", args: { query: "input" }, as: "field" },
  ]);
  for (const r of first) expect(r, r.text).toMatchObject({ ok: true });
  expect(first[1]!.text).toMatch(/--- iframe http:\/\/localhost.*\n(.*\n)*?\[f\d+e\d+\] textbox/);
  await expect(page.locator("#log")).toHaveText("srcdoc;");

  // Only 127.0.0.1 is allowlisted: typing into the localhost frame asks, naming that host.
  const pending = await panel.send([
    { tool: "browser_find", args: { query: "input" }, as: "field" },
    { tool: "browser_type", args: { ref: "$field", text: "dal frame" } },
  ]);
  await expect(panel.cards).toContainText("localhost");
  await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
  for (const r of await pending.result()) expect(r, r.text).toMatchObject({ ok: true });
  await expect(page.frameLocator("#cross").locator("input").first()).toHaveValue("dal frame");

  // An excluded frame is neither listed nor reachable.
  await ext.sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "ask", allowlist: [], blocklist: ["localhost"] } }));
  const last = await panel.run([{ tool: "browser_read_page" }]);
  expect(last[0]!.text).not.toContain("localhost");
});

test("Recording my actions follows into iframes, except those of excluded sites", async ({ panel, ext, openSite }) => {
  const { page } = await openSite("frames.html");
  const cross = page.frameLocator("#cross");
  await expect(cross.locator("input").first()).toBeVisible();
  const record = async () => {
    await page.bringToFront();
    await panel.page.evaluate(() => document.getElementById("record-user")!.click());
  };
  const stop = async () => {
    const download = panel.page.waitForEvent("download");
    await panel.page.evaluate(() => document.getElementById("record-user")!.click());
    return (await import("node:fs/promises")).readFile(await (await download).path(), "utf8");
  };

  await record();
  await expect(panel.page.locator("#record-banner")).toBeVisible();
  await page.frameLocator("#same").getByRole("button").click();
  await cross.locator("input").first().click();
  await page.keyboard.type("uno");
  await page.keyboard.press("Tab");
  // A frame that loads later is listened to as well.
  await page.evaluate(() => {
    const late = document.body.appendChild(document.createElement("iframe"));
    late.id = "late";
    late.srcdoc = "<button>Arrivato dopo</button>";
  });
  const late = page.frameLocator("#late").getByRole("button");
  await expect(late).toBeVisible();
  await page.waitForTimeout(500);
  await late.click();
  const code = await stop();
  expect(code).toContain('page.frameLocator("#same").getByRole("button", { name: "Bottone interno" }).click()');
  expect(code).toContain(`page.frames().find((f) => f.url().startsWith("${ext.baseUrl.replace("127.0.0.1", "localhost")}/form.html"))!`);
  expect(code).toContain('.fill("uno")');
  expect(code).toContain('page.frameLocator("#late").getByRole("button", { name: "Arrivato dopo" })');

  await ext.sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "ask", allowlist: [], blocklist: ["localhost"] } }));
  await record();
  await expect(panel.page.locator("#record-banner")).toBeVisible();
  await cross.locator("input").first().click();
  await page.keyboard.type("segreto");
  await page.keyboard.press("Tab");
  await page.frameLocator("#same").getByRole("button").click();
  const filtered = await stop();
  expect(filtered).toContain("Bottone interno");
  expect(filtered).not.toContain("segreto");
  expect(filtered).not.toContain("localhost");
});
