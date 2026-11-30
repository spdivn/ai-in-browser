import { expect, test } from "./fixtures";

test("Mouse: on the visible tab the page glides and the cursor moves frame by frame", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("long.html");
  await panel.allowFixtureSite();
  await page.bringToFront();
  // Samples what a watcher would see, every animation frame.
  await page.evaluate(() => {
    const seen = { scroll: new Set<number>(), cursor: new Set<string>() };
    (window as any).seen = seen;
    const sample = () => {
      seen.scroll.add(Math.round(window.scrollY));
      const cursor = document.getElementById("cib-agent-overlay")?.shadowRoot?.querySelector<HTMLElement>(".cursor:not([hidden])");
      if (cursor) seen.cursor.add(getComputedStyle(cursor).transform);
      requestAnimationFrame(sample);
    };
    sample();
  });
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "Sopra" }, as: "top" },
    { tool: "browser_find", args: { query: "Sotto" }, as: "bottom" },
    { tool: "browser_click", args: { ref: "$top" } },
    { tool: "browser_click", args: { ref: "$bottom" } },
    { tool: "browser_scroll", args: { direction: "top" } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  await expect(page).toHaveTitle("cliccato");
  expect(results.at(-1)!.text).toContain("y=0");
  const seen = await page.evaluate(() => ({ scroll: (window as any).seen.scroll.size, cursor: (window as any).seen.cursor.size }));
  expect(seen.scroll).toBeGreaterThan(10);
  expect(seen.cursor).toBeGreaterThan(15);
});

test("Typing: the visible field fills up progressively, each form field in turn", async ({ panel, openSite }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.allowFixtureSite();
  await page.bringToFront();
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as any).seen = seen;
    document.addEventListener("input", (e) => seen.add((e.target as HTMLInputElement).value ?? ""), true);
  });
  const results = await panel.run([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_find", args: { query: "#name" }, as: "field" },
    { tool: "browser_type", args: { ref: "$field", text: "testo di prova" } },
  ]);
  for (const r of results) expect(r, r.text).toMatchObject({ ok: true });
  expect(await page.evaluate(() => (window as any).seen.size)).toBeGreaterThanOrEqual(10);
});
