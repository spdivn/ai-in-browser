import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./fixtures";

function hubPid(home: string): number {
  const log = fs.readFileSync(path.join(home, ".copilot-in-browser", "hub.log"), "utf8");
  const pids = [...log.matchAll(/hub started pid=(\d+)/g)];
  return Number(pids.at(-1)![1]);
}
const copilotPid = (home: string) => Number(fs.readFileSync(path.join(home, "fake-copilot.pid"), "utf8"));

for (const [what, pid] of [
  ["the hub", hubPid],
  ["copilot", copilotPid],
] as const) {
  test(`resumes the chat by itself when ${what} dies`, async ({ panel, ext }) => {
    const { page } = panel;
    const text = `prima di ${what === "copilot" ? "copilot" : "hub"} ${Date.now()}`;
    await page.locator("#input").fill(text);
    await page.locator("#input").press("Enter");
    await expect(page.locator("#messages .msg.agent", { hasText: `ECHO ${text}` })).toBeVisible();

    process.kill(pid(ext.home), "SIGKILL");

    await expect(page.locator("#messages")).toContainText("Sessione ripristinata", { timeout: 20_000 });
    await expect(page.locator("#status")).toHaveText("Pronto");
    await expect(page.locator("#messages .msg.user", { hasText: text })).toBeVisible();
  });
}
