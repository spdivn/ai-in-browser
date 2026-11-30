import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures";

test("Panel: tables render, the chat exports as markdown, the last answer regenerates", async ({ panel }) => {
  const send = async (text: string) => {
    await expect(panel.page.locator("#status")).toHaveText("Pronto", { timeout: 15_000 });
    await panel.page.fill("#input", text);
    await panel.page.press("#input", "Enter");
  };
  await send("dati\n| a | b |\n|---|---|\n| 1 | 2 |");
  const answer = panel.page.locator(".msg.agent").last();
  await expect(answer.locator("table td")).toHaveText(["1", "2"]);

  const answers = await panel.page.locator(".msg.agent").count();
  await answer.locator(".retry").click();
  await expect(panel.page.locator(".msg.agent")).toHaveCount(answers + 1);

  await panel.page.locator('[popovertarget="history"]').click();
  const download = panel.page.waitForEvent("download");
  await panel.page.locator("#chat-export").click();
  const file = await (await download).path();
  expect(readFileSync(file, "utf8")).toContain("## Copilot\n\nECHO dati\n| a | b |");
});
