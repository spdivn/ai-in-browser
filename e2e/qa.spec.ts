import { expect, test } from "./fixtures";

test("QA tools: audit, performance, and emulation that lasts until the answer ends", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("qa.html");
  await panel.allowFixtureSite();
  const probe = `({dark: matchMedia("(prefers-color-scheme: dark)").matches, calm: matchMedia("(prefers-reduced-motion: reduce)").matches})`;
  const results = await panel.runApproving([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_audit" },
    { tool: "browser_performance" },
    { tool: "browser_emulate", args: { colorScheme: "dark", reducedMotion: "reduce", network: "offline" } },
    { tool: "browser_evaluate", args: { code: probe } },
    { tool: "browser_evaluate", args: { code: `fetch(location.href, {cache: "no-store"}).then(() => "online", () => "offline")` } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(results[1]!.text).toContain("Immagini non caricate (1)");
  expect(results[1]!.text).toContain('input[name="email"]');
  expect(results[1]!.text).toContain("button.icon");
  expect(results[2]!.text).toMatch(/First Contentful Paint: \d+ ms/);
  expect(results[2]!.text).toMatch(/Largest Contentful Paint: (\d+ ms|n\/d)/);
  expect(results[4]!.text).toContain('{"dark":true,"calm":true}');
  expect(results[5]!.text).toContain("offline");
  // The answer is over: the debugger is released and the emulation with it.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(255, 255, 255)");
  await expect
    .poll(() =>
      page.evaluate(() =>
        fetch(location.href, { cache: "no-store" }).then(
          () => "online",
          () => "offline",
        ),
      ),
    )
    .toBe("online");
});

test("QA tools: mocks, request details, accessibility, styles, storage and uploads", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("qa.html");
  await panel.allowFixtureSite();
  await page.evaluate(() => {
    localStorage.setItem("theme", "scuro");
    localStorage.setItem("auth_token", "abc123");
    document.cookie = "sid=segreto";
  });
  const results = await panel.runApproving([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_console" },
    { tool: "browser_mock", args: { pattern: "/api/items", status: 503, body: '{"password":"p4ss","msg":"giu"}' } },
    { tool: "browser_evaluate", args: { code: `fetch("/api/items").then(async (r) => r.status + " " + (await r.text()).includes("giu"))` } },
    { tool: "browser_network", args: { failed: "true" } },
    { tool: "browser_request", args: { id: 1 } },
    { tool: "browser_accessibility" },
    { tool: "browser_find", args: { query: ".faint" }, as: "p" },
    { tool: "browser_styles", args: { ref: "$p" } },
    { tool: "browser_storage", args: { kind: "local" } },
    { tool: "browser_storage", args: { kind: "cookies" } },
    { tool: "browser_find", args: { query: "#file" }, as: "f" },
    { tool: "browser_upload", args: { ref: "$f", name: "dati.csv", content: "a,b" } },
    { tool: "browser_audit" },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(results[3]!.text).toContain("503 true");
  expect(results[4]!.text).toMatch(/#\d+ GET 503 Fetch .*\/api\/items/);
  expect(results[5]!.text).not.toContain("p4ss");
  expect(results[6]!.text).toContain('heading "QA"');
  expect(results[8]!.text).toContain("color: rgb(200, 200, 200)");
  expect(results[9]!.text).toContain("theme = scuro");
  expect(results[9]!.text).not.toContain("abc123");
  expect(results[10]!.text).toContain("sid (7 caratteri, valore nascosto)");
  expect(results[10]!.text).not.toContain("segreto");
  expect(await page.locator("#file").evaluate((e: HTMLInputElement) => e.files![0]!.name)).toBe("dati.csv");
  expect(results[13]!.text).toContain("Contrasto insufficiente");
});

test("Files: the user picks what goes into a file field, and downloads of the site are reported", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("qa.html");
  await panel.setMode("auto");
  await panel.allowFixtureSite();
  const pending = await panel.send([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "#file" }, as: "f" },
    { tool: "browser_request_file", args: { ref: "$f" } },
    { tool: "browser_find", args: { query: "#dl" }, as: "d" },
    { tool: "browser_click", args: { ref: "$d" } },
    { tool: "browser_downloads", args: { wait: 5 } },
  ]);
  await panel.cards.locator('input[type="file"]').setInputFiles({ name: "mio.txt", mimeType: "text/plain", buffer: Buffer.from("ciao") });
  const results = await pending.result();
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(await page.locator("#file").evaluate((e: HTMLInputElement) => e.files![0]!.text())).toBe("ciao");
  expect(results[5]!.text).toMatch(/ · (complete|in_progress) · \d+ byte · /);
});

test("QA tools: the full audit runs axe-core in the page", async ({ panel, openSite }) => {
  const { tabId } = await openSite("qa.html");
  await panel.allowFixtureSite();
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_audit", args: { full: "true" } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(results[1]!.text).toContain("] image-alt: ");
  expect(results[1]!.text).toContain("] button-name: ");
  expect(results[1]!.text).toContain("] html-has-lang: ");
});
