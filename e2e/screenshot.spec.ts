import { expect, test } from "./fixtures";

test("screenshots never contain the agent overlay", async ({ panel, openSite }) => {
  const { tabId } = await openSite("form.html");
  await panel.allowFixtureSite();
  const results = await panel.runApproving([
    { tool: "browser_tab_select", args: { tabId } },
    { tool: "browser_get_page_text" },
    { tool: "browser_evaluate", args: { code: "!!document.getElementById('cib-agent-overlay')" } },
    { tool: "browser_screenshot", keepImage: true },
  ]);
  expect(results.every((r) => r.ok)).toBe(true);
  expect(results[2].text).toContain("true");
  const jpeg = results[3].images?.[0];
  expect(jpeg).toBeTruthy();
  // The overlay draws a purple bar on the top rows: count purple pixels there.
  const purple = await panel.page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${data}`;
    await img.decode();
    const canvas = new OffscreenCanvas(img.width, 6);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, 6).data;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i + 2] - px[i + 1] > 60) n++;
    return n;
  }, jpeg!);
  expect(purple).toBe(0);
});
