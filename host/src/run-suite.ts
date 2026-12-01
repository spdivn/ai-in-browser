/** `npm run suite -- <export.json> [suite…]`. Exit code: 0 all passed, 1 a case failed, 2 it could not run. */
import { exec, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseBackup } from "../../extension/src/sidepanel/settings-io";
import { setLang, t } from "../../extension/src/i18n";
import { byLabel, junitReport, suiteReport } from "../../extension/src/sidepanel/qa-suite";
import { envLang } from "../../shared/lang";
import { mergePath } from "./install-lib";
import { HubClient } from "./ipc-client";
import { configPath, socketPath, tokenPath } from "./paths";
import { parseArgs, runSuite, selectSuites, type Spawned } from "./run-suite-lib";

const CASE_TIMEOUT_MS = 10 * 60_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

/** The Copilot path and PATH that setup saved, with defaults when there is no config. */
function configured(): { copilotPath: string; path?: string } {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    return { copilotPath: cfg.copilotPath ?? "copilot", path: typeof cfg.path === "string" ? cfg.path : undefined };
  } catch {
    return { copilotPath: "copilot" };
  }
}

/** Runs the chosen suites, writes one report per suite and returns the exit status. */
async function main(): Promise<number> {
  setLang(envLang());
  const options = parseArgs(process.argv.slice(2));
  // The one argument typed by the user that reaches the command line (a shell one on Windows).
  if (options.model && !/^[\w.-]+$/.test(options.model)) throw new Error(t("qa.cli.badModel"));
  const backup = parseBackup(fs.readFileSync(options.file, "utf8"));
  if (!backup) throw new Error(t("qa.cli.badFile"));
  const suites = selectSuites(backup.qaSuites, options.names);
  const cfg = configured();
  process.env.PATH = mergePath(path.delimiter, [process.env.PATH, cfg.path]);
  /** Runs one `copilot` process with the prompt on its stdin and collects its output. */
  const copilot: Spawned = (args, prompt) =>
    new Promise((resolve) => {
      const limits = { timeout: CASE_TIMEOUT_MS, maxBuffer: MAX_OUTPUT };
      /** Packs the finished process's output and exit code. */
      const done = (error: Error | null, stdout: string, stderr: string) =>
        resolve({ stdout, stderr: stderr || (error?.message ?? ""), code: error ? ((error as { code?: number }).code ?? null) : 0 });
      // On Windows copilot is a .cmd shim and needs a shell: every argument is fixed or validated.
      const child = process.platform === "win32" ? exec(`"${cfg.copilotPath}" ${args.join(" ")}`, limits, done) : execFile(cfg.copilotPath, args, limits, done);
      child.stdin?.end(prompt);
    });
  // The written checks go straight to the extension, as any terminal call does.
  const hub = new HubClient(socketPath(), fs.existsSync(tokenPath()) ? fs.readFileSync(tokenPath(), "utf8").trim() : "");
  fs.mkdirSync(options.out, { recursive: true });
  let failed = 0;
  for (const suite of suites) {
    console.log(t("qa.cli.running", { name: suite.name, total: suite.cases.length }));
    const results = await runSuite(suite, copilot, {
      session: crypto.randomUUID(),
      model: options.model,
      verify: (n, a) => hub.call(n, a),
      screenshot: options.screenshot,
    });
    for (const r of results) console.log(`  ${r.passed ? "PASS" : "FAIL"} [${byLabel(r.by)}] ${r.action}`);
    failed += results.filter((r) => !r.passed).length;
    const base = path.join(options.out, suite.name.replace(/[^\p{L}\p{N}_-]+/gu, "-"));
    fs.writeFileSync(`${base}.md`, suiteReport(suite, results, new Date()));
    fs.writeFileSync(`${base}.xml`, junitReport(suite, results));
    console.log(`  report: ${base}.md, ${base}.xml`);
  }
  hub.close();
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  },
);
