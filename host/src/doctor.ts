import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extensionIdFromKey, extensionIds } from "./install-lib";
import { formatChecks, probeHub, runChecks } from "./doctor-lib";

const distDir = path.dirname(fileURLToPath(import.meta.url));

/** The extension IDs to check: the `--extension-id` arguments, the built manifest's key (when present), the development and Store IDs. */
function checkedIds(argv: string[]): string[] {
  const ids = extensionIds(argv) ?? [];
  try {
    const { key } = JSON.parse(fs.readFileSync(path.join(distDir, "..", "extension", "manifest.json"), "utf8")) as { key?: string };
    if (key) return [...new Set([...ids, extensionIdFromKey(key)])];
  } catch {
    // No built extension next to the host: the known IDs are enough.
  }
  return ids;
}

const home = os.homedir();
const checks = await runChecks({
  home,
  copilotHome: process.env.COPILOT_HOME || path.join(home, ".copilot"),
  platform: process.platform,
  user: os.userInfo().username,
  distDir,
  nodeVersion: process.version,
  extensionIds: checkedIds(process.argv.slice(2)),
  exec: (cmd, args, timeout) =>
    new Promise((resolve) => {
      // .cmd/.bat shims cannot be run without a shell on Windows.
      const shell = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
      execFile(cmd, args, { timeout, shell, windowsHide: true }, (err, stdout) => resolve({ ok: !err, out: String(stdout) }));
    }),
  probeHub: (socket, token) => probeHub(socket, token),
});
console.log(formatChecks(checks));
process.exitCode = checks.some((c) => c.level === "fail") ? 1 : 0;
