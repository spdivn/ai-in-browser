import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME, LEGACY_HOST_NAMES } from "../../shared/constants";
import {
  WINDOWS_REGISTRY_KEYS,
  copyHostFiles,
  extensionIdFromKey,
  extensionIds,
  launcherScript,
  manifestDirs,
  mergeMcpConfig,
  nativeManifest,
  pickWindowsExecutable,
  userPath,
  windowsRegistryKeys,
} from "./install-lib";
import { t } from "./i18n";
import { appDir, configPath, tokenPath } from "./paths";

/** Prints an installation error and exits with status 1. */
function fail(msg: string): never {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

const distDir = path.dirname(fileURLToPath(import.meta.url));

/** IDs written in allowed_origins: the `--extension-id` arguments, the built manifest's key (when present), the development and Store IDs. */
function resolveExtensionIds(argv: string[]): string[] {
  const ids = extensionIds(argv);
  if (!ids) fail(t("install.usage"));
  try {
    const { key } = JSON.parse(fs.readFileSync(path.join(distDir, "..", "extension", "manifest.json"), "utf8")) as { key?: string };
    if (key) return [...new Set([...ids, extensionIdFromKey(key)])];
  } catch {
    // No built extension next to the host (npm package, host-only zip): the known IDs are enough.
  }
  return ids;
}

const ids = resolveExtensionIds(process.argv.slice(2));
// From npx the scripts sit in a cache that can be wiped: copy them next to the token and config.
const copy = process.argv.includes("--copy");

const platform = process.platform;
const home = os.homedir();
const dir = appDir(home);

let copilotPath: string | undefined;
try {
  copilotPath =
    platform === "win32"
      ? pickWindowsExecutable(execFileSync("where", ["copilot"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))
      : execFileSync("sh", ["-c", "command -v copilot"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
          .split(/\r?\n/)[0]
          .trim() || undefined;
} catch {
  copilotPath = undefined;
}
if (!copilotPath) {
  fail(platform === "win32" ? t("install.noCopilotWin") : t("install.noCopilot"));
}

const hostDir = copy ? path.join(dir, "host") : distDir;
const hubJs = path.join(hostDir, "hub.js");
const mcpJs = path.join(hostDir, "browser-mcp.js");

// Merge MCP config before touching anything, so a broken user file aborts the install cleanly.
const mcpFile = path.join(process.env.COPILOT_HOME || path.join(home, ".copilot"), "mcp-config.json");
let mcpContent: string;
try {
  const existing = fs.existsSync(mcpFile) ? fs.readFileSync(mcpFile, "utf8") : undefined;
  mcpContent = mergeMcpConfig(existing, { command: process.execPath, args: [mcpJs] }, mcpFile);
} catch (e) {
  fail((e as Error).message);
}

fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.chmodSync(dir, 0o700);
if (copy) copyHostFiles(distDir, hostDir);

const tokenFile = tokenPath(home);
if (!fs.existsSync(tokenFile) || fs.readFileSync(tokenFile, "utf8").trim() === "") {
  fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
}
fs.chmodSync(tokenFile, 0o600);

fs.writeFileSync(configPath(home), JSON.stringify({ copilotPath, path: userPath(process.env.PATH, path.delimiter) }, null, 2));

const launcher = launcherScript(platform, process.execPath, hubJs);
const launcherPath = path.join(dir, launcher.fileName);
fs.writeFileSync(launcherPath, launcher.content, { mode: 0o755 });

const manifest = JSON.stringify(nativeManifest(launcherPath, ids), null, 2);
const registered: string[] = [];
if (platform === "win32") {
  const manifestFile = path.join(dir, `${HOST_NAME}.json`);
  fs.writeFileSync(manifestFile, manifest);
  for (const key of WINDOWS_REGISTRY_KEYS) {
    try {
      execFileSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestFile, "/f"], { stdio: "ignore" });
    } catch (e) {
      fail(t("install.registryFailed", { key, error: (e as Error).message }));
    }
    registered.push(key);
  }
} else {
  const candidates = manifestDirs(platform, home);
  for (const { dir: d, requires } of candidates) {
    if (!fs.existsSync(requires)) continue;
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `${HOST_NAME}.json`), manifest);
    registered.push(d);
  }
  if (registered.length === 0) {
    fail(t("install.noBrowser", { dirs: candidates.map((c) => c.requires).join("\n  ") }));
  }
}

// Older versions registered the host under another name: drop it, so only one registration is left.
for (const name of LEGACY_HOST_NAMES) {
  if (platform === "win32") {
    for (const key of windowsRegistryKeys(name)) {
      try {
        execFileSync("reg", ["delete", key, "/f"], { stdio: "ignore" });
      } catch {
        // Not registered for this browser.
      }
    }
  } else {
    for (const { dir: d } of manifestDirs(platform, home)) fs.rmSync(path.join(d, `${name}.json`), { force: true });
  }
}

fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
const tmpMcp = `${mcpFile}.${process.pid}.tmp`;
fs.writeFileSync(tmpMcp, mcpContent);
fs.renameSync(tmpMcp, mcpFile);

console.log(t("install.ids", { ids: ids.join(", ") }));
if (copy) console.log(t("install.copied", { dir: hostDir }));
console.log(t("install.registered", { list: registered.join("\n  ") }));
console.log(t("install.mcpAdded", { file: mcpFile }));
console.log(t("install.next"));
