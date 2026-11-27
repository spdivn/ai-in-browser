import { expect, test } from "./fixtures";

test.beforeEach(async ({ panel }) => panel.allowFixtureSite());

test("viewport emulation changes innerWidth", async ({ panel, openSite }) => {
  const { tabId } = await openSite("scroll.html");
  const results = await panel.runApproving([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_set_viewport", args: { width: 402 } },
    { tool: "browser_evaluate", args: { code: "innerWidth" } },
  ]);
  expect(results.every((r) => r.ok)).toBe(true);
  expect(results[2].text).toContain("402");
});

test("console and network are recorded", async ({ panel, openSite, ext }) => {
  const { tabId } = await openSite("form.html");
  const results = await panel.runApproving([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_console" },
    { tool: "browser_network" },
    { tool: "browser_evaluate", args: { code: "console.error('e2e-boom'); 1" } },
    { tool: "browser_console" },
    { tool: "browser_navigate", args: { url: `${ext.baseUrl}/form.html` } },
    { tool: "browser_network" },
  ]);
  expect(results.every((r) => r.ok)).toBe(true);
  expect(results[4].text).toContain("e2e-boom");
  expect(results[6].text).toContain("form.html");
});
