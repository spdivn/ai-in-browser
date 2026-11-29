/** `npm run suite -- <export.json> [suite…]`. Exit code: 0 all passed, 1 a case failed, 2 it could not run. */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseBackup } from "../../extension/src/sidepanel/settings-io";
import { suiteReport } from "../../extension/src/sidepanel/qa-suite";
import { mergePath } from "./install-lib";
import { configPath } from "./paths";
import { parseArgs, runSuite, selectSuites, type Spawned } from "./run-suite-lib";

const CASE_TIMEOUT_MS = 10 * 60_000;
const MAX_OUTPUT = 64 * 1024 * 1024;

function configured(): { copilotPath: string; path?: string } {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    return { copilotPath: cfg.copilotPath ?? "copilot", path: typeof cfg.path === "string" ? cfg.path : undefined };
  } catch {
    return { copilotPath: "copilot" };
  }
}

async function main(): Promise<number> {
  // On Windows copilot is a .cmd shim: the suite's text would pass through a shell.
  if (process.platform === "win32") throw new Error("run-suite non è supportato su Windows.");
  const options = parseArgs(process.argv.slice(2));
  const backup = parseBackup(fs.readFileSync(options.file, "utf8"));
  if (!backup) throw new Error("Il file non è un'esportazione di Copilot in Browser.");
  const suites = selectSuites(backup.qaSuites, options.names);
  const cfg = configured();
  process.env.PATH = mergePath(path.delimiter, [process.env.PATH, cfg.path]);
  const copilot: Spawned = (args) =>
    new Promise((resolve) => {
      const child = execFile(cfg.copilotPath, args, { timeout: CASE_TIMEOUT_MS, maxBuffer: MAX_OUTPUT }, (error, stdout, stderr) =>
        resolve({ stdout, stderr: stderr || (error?.message ?? ""), code: error ? ((error as { code?: number }).code ?? null) : 0 }),
      );
      // With an open pipe copilot would wait for more input.
      child.stdin?.end();
    });
  fs.mkdirSync(options.out, { recursive: true });
  let failed = 0;
  for (const suite of suites) {
    console.log(`Suite «${suite.name}»: ${suite.cases.length} casi…`);
    const results = await runSuite(suite, copilot, { session: crypto.randomUUID(), model: options.model });
    for (const r of results) console.log(`  ${r.passed ? "PASS" : "FAIL"} [${r.checked ? "verifica" : "giudizio"}] ${r.action}`);
    failed += results.filter((r) => !r.passed).length;
    const file = path.join(options.out, `${suite.name.replace(/[^\p{L}\p{N}_-]+/gu, "-")}.md`);
    fs.writeFileSync(file, suiteReport(suite, results, new Date()));
    console.log(`  report: ${file}`);
  }
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  },
);
