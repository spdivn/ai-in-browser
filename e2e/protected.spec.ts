import { expect, tabIdOf, test } from "./fixtures";

test("internal browser pages cannot be selected", async ({ ext, panel }) => {
  const page = await ext.context.newPage();
  await page.goto("chrome://version");
  const tabId = await tabIdOf(ext.sw, page.url());
  const results = await panel.run([{ tool: "browser_tab_select", args: { tabId } }]);
  expect(results[0]).toMatchObject({ ok: false, text: expect.stringContaining("Pagina protetta") });
});
