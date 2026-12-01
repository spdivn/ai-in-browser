import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOST_NAME, LEGACY_HOST_NAMES, MCP_SERVER_NAME } from "../../shared/constants";
import { manifestDirs, removeMcpServer, windowsRegistryKeys } from "./install-lib";
import { t } from "./i18n";
import { appDir } from "./paths";

const platform = process.platform;
const home = os.homedir();
const removed: string[] = [];
const problems: string[] = [];

// Native Messaging registration: without it the browser can no longer start the hub.
const names = [HOST_NAME, ...LEGACY_HOST_NAMES];
if (platform === "win32") {
  for (const key of names.flatMap(windowsRegistryKeys)) {
    try {
      execFileSync("reg", ["query", key], { stdio: "ignore" });
    } catch {
      continue; // Not registered for this browser.
    }
    try {
      execFileSync("reg", ["delete", key, "/f"], { stdio: "ignore" });
      removed.push(key);
    } catch (e) {
      problems.push(t("uninstall.registryKey", { key, error: (e as Error).message }));
    }
  }
} else {
  for (const file of manifestDirs(platform, home).flatMap(({ dir }) => names.map((n) => path.join(dir, `${n}.json`)))) {
    if (!fs.existsSync(file)) continue;
    fs.rmSync(file, { force: true });
    removed.push(file);
  }
}

// MCP server entry for the terminal `copilot`; the other servers are kept.
const mcpFile = path.join(process.env.COPILOT_HOME || path.join(home, ".copilot"), "mcp-config.json");
try {
  const updated = removeMcpServer(fs.existsSync(mcpFile) ? fs.readFileSync(mcpFile, "utf8") : undefined, mcpFile);
  if (updated !== undefined) {
    const tmp = `${mcpFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, updated);
    fs.renameSync(tmp, mcpFile);
    removed.push(`${mcpFile} (server "${MCP_SERVER_NAME}")`);
  }
} catch (e) {
  problems.push((e as Error).message);
}

// App folder: token, config, launcher, Windows manifest, socket, log.
const dir = appDir(home);
if (fs.existsSync(dir)) {
  fs.rmSync(dir, { recursive: true, force: true });
  removed.push(dir);
}

console.log(removed.length ? t("uninstall.removed", { list: removed.join("\n  ") }) : t("uninstall.nothing"));
for (const p of problems) console.error(`✖ ${p}`);
console.log(t("uninstall.next"));
process.exit(problems.length ? 1 : 0);
