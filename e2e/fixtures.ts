import { test as base, chromium, expect, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "..");
const extensionDir = path.join(root, "dist", "extension");
const HOST_NAME = "dev.spdivn.ai_pilot";

export interface Step {
  tool: string;
  args?: Record<string, unknown>;
  /** Saves the result text: later steps can pass "$name" to use its first ref. */
  as?: string;
  continueOnError?: boolean;
  /** Keeps the base64 images of the result (read back from the results file). */
  keepImage?: boolean;
}
export interface StepResult {
  ok: boolean;
  text: string;
  images?: string[];
}

export interface ExtEnv {
  context: BrowserContext;
  sw: Worker;
  home: string;
  /** HOME and COPILOT_HOME of the throwaway profile: browser-mcp started by a test must use them. */
  env: NodeJS.ProcessEnv;
  baseUrl: string;
  resultsFile: string;
}

export class Panel {
  constructor(
    readonly page: Page,
    private ext: ExtEnv,
  ) {}

  /** Pending confirmation cards; one that is fading out after a reply no longer counts. */
  get cards() {
    return this.page.locator("#requests .card:not(.leaving)");
  }

  async setMode(mode: "readonly" | "ask" | "auto"): Promise<void> {
    await this.page.locator(`#mode input[value="${mode}"]`).check();
  }

  /** Auto mode with the fixture server allowlisted: actions run without cards. */
  async allowFixtureSite(): Promise<void> {
    await this.ext.sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "auto", allowlist: ["127.0.0.1"] } }));
    await expect(this.page.locator('#mode input[value="auto"]')).toBeChecked();
  }

  /** The full settings page, opened in a new tab on one of its sections. */
  async openSettings(section: string): Promise<Page> {
    const page = await this.ext.context.newPage();
    await page.goto(new URL(`settings.html#${section}`, this.page.url()).href);
    return page;
  }

  /** Sends a scripted prompt to the fake Copilot; `result()` resolves with its step results once the answer ends. */
  async send(steps: Step[]): Promise<{ result: () => Promise<StepResult[]> }> {
    const status = this.page.locator("#status");
    await expect(status).toHaveText("Pronto", { timeout: 15_000 });
    const before = readResults(this.ext.resultsFile).length;
    const answers = this.page.locator("#messages .msg.agent", { hasText: "RESULT" });
    const shown = await answers.count();
    await this.page.locator("#input").fill(JSON.stringify(steps));
    await this.page.locator("#input").press("Enter");
    return {
      result: async () => {
        await expect.poll(() => readResults(this.ext.resultsFile).length, { timeout: 60_000 }).toBeGreaterThan(before);
        await expect(answers).toHaveCount(shown + 1);
        await expect(status).toHaveText("Pronto");
        return readResults(this.ext.resultsFile)[before];
      },
    };
  }

  async run(steps: Step[]): Promise<StepResult[]> {
    return (await this.send(steps)).result();
  }

  /** Like `run`, approving once every confirmation card that shows up (browser_evaluate always asks). */
  async runApproving(steps: Step[]): Promise<StepResult[]> {
    const before = readResults(this.ext.resultsFile).length;
    const pending = await this.send(steps);
    const allow = this.cards.getByRole("button", { name: "Consenti", exact: true });
    while (readResults(this.ext.resultsFile).length <= before) {
      if (await allow.count()) await allow.first().click();
      else await this.page.waitForTimeout(100);
    }
    return pending.result();
  }
}

function readResults(file: string): StepResult[][] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as StepResult[]);
}

function serve(dir: string): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const file = path.join(dir, path.normalize(decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": file.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream" }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function launch(): Promise<{ ext: ExtEnv; close: () => Promise<void> }> {
  if (!fs.existsSync(path.join(extensionDir, "manifest.json"))) throw new Error("dist/ mancante: esegui `npm run build` (o `npm run test:e2e`).");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cib-e2e-"));
  const profile = path.join(home, "profile");
  const copilotHome = path.join(home, ".copilot");
  for (const d of [path.join(home, ".config", "chromium"), copilotHome]) fs.mkdirSync(d, { recursive: true });
  const resultsFile = path.join(home, "fake-copilot-results.jsonl");
  const env = { ...process.env, HOME: home, COPILOT_HOME: copilotHome, FAKE_COPILOT_RESULTS: resultsFile };

  execFileSync(process.execPath, [path.join(root, "dist", "host", "install.js")], { env, stdio: "pipe" });
  // With --user-data-dir, Chromium looks for user-level hosts in <profile>/NativeMessagingHosts.
  const nmDir = path.join(profile, "NativeMessagingHosts");
  fs.mkdirSync(nmDir, { recursive: true });
  fs.copyFileSync(path.join(home, ".config", "chromium", "NativeMessagingHosts", `${HOST_NAME}.json`), path.join(nmDir, `${HOST_NAME}.json`));
  const configFile = path.join(home, ".copilot-in-browser", "config.json");
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  fs.writeFileSync(configFile, JSON.stringify({ ...config, copilotPath: path.join(root, "e2e", "fake-copilot.mjs") }));

  const server = await serve(path.join(root, "test", "fixtures"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: !process.env.HEADED,
    locale: "it-IT",
    env,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const ext: ExtEnv = { context, sw, home, env, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, resultsFile };
  return {
    ext,
    close: async () => {
      await context.close();
      server.close();
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

export const test = base.extend<{ panel: Panel; openSite: (file: string) => Promise<{ page: Page; tabId: number }> }, { ext: ExtEnv }>({
  ext: [
    async ({}, use, workerInfo) /* eslint-disable-line no-empty-pattern */ => {
      const { ext, close } = await launch();
      try {
        await use(ext);
      } finally {
        const log = path.join(ext.home, ".copilot-in-browser", "hub.log");
        if (fs.existsSync(log)) fs.copyFileSync(log, workerInfo.project.outputDir + `/hub-${workerInfo.workerIndex}.log`);
        await close();
      }
    },
    { scope: "worker" },
  ],

  panel: async ({ ext }, use, testInfo) => {
    const { context, sw } = ext;
    // Several tests run scripts: the setting is off by default.
    await sw.evaluate(() => chrome.storage.local.set({ perm: { mode: "ask", allowlist: [] }, scripts: true }));
    const id = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/sidepanel.html`);
    await expect(page.locator("#status")).toHaveText("Pronto", { timeout: 15_000 });
    try {
      await use(new Panel(page, ext));
    } finally {
      const log = path.join(ext.home, ".copilot-in-browser", "hub.log");
      if (testInfo.status !== testInfo.expectedStatus && fs.existsSync(log)) await testInfo.attach("hub.log", { path: log });
      // Keep the first (blank) page: Chromium quits with its last window.
      for (const p of context.pages().slice(1)) await p.close();
    }
  },

  openSite: async ({ ext }, use) => {
    await use(async (file) => {
      const page = await ext.context.newPage();
      const url = `${ext.baseUrl}/${file}`;
      await page.goto(url);
      return { page, tabId: await tabIdOf(ext.sw, url) };
    });
  },
});

export async function tabIdOf(sw: Worker, url: string): Promise<number> {
  const id = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  if (id === undefined) throw new Error(`Tab non trovata: ${url}`);
  return id;
}

export { expect };
