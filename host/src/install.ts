import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME } from "../../shared/constants";
import { WINDOWS_REGISTRY_KEYS, isValidExtensionId, launcherScript, manifestDirs, mergeMcpConfig, nativeManifest, pickWindowsExecutable } from "./install-lib";
import { appDir, configPath, tokenPath } from "./paths";

function fail(msg: string): never {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const extensionId = argv[argv.indexOf("--extension-id") + 1];
if (!argv.includes("--extension-id") || !isValidExtensionId(extensionId)) {
  fail("Uso: npm run install-host -- --extension-id <ID mostrato in chrome://extensions>");
}

const platform = process.platform;
const home = os.homedir();
const dir = appDir(home);

let copilotPath: string | undefined;
try {
  copilotPath =
    platform === "win32"
      ? pickWindowsExecutable(execFileSync("where", ["copilot"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))
      : execFileSync("sh", ["-c", "command -v copilot"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split(/\r?\n/)[0].trim() || undefined;
} catch {
  copilotPath = undefined;
}
if (!copilotPath) {
  fail(platform === "win32" ? "Copilot CLI (.exe/.cmd/.bat) non trovato nel PATH. Installalo e riprova." : "Copilot CLI non trovato nel PATH. Installalo e riprova.");
}

const distDir = path.dirname(fileURLToPath(import.meta.url));
const hubJs = path.join(distDir, "hub.js");
const mcpJs = path.join(distDir, "browser-mcp.js");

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

const tokenFile = tokenPath(home);
if (!fs.existsSync(tokenFile) || fs.readFileSync(tokenFile, "utf8").trim() === "") {
  fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
}
fs.chmodSync(tokenFile, 0o600);

fs.writeFileSync(configPath(home), JSON.stringify({ copilotPath }, null, 2));

const launcher = launcherScript(platform, process.execPath, hubJs);
const launcherPath = path.join(dir, launcher.fileName);
fs.writeFileSync(launcherPath, launcher.content, { mode: 0o755 });

const manifest = JSON.stringify(nativeManifest(launcherPath, extensionId), null, 2);
const registered: string[] = [];
if (platform === "win32") {
  const manifestFile = path.join(dir, `${HOST_NAME}.json`);
  fs.writeFileSync(manifestFile, manifest);
  for (const key of WINDOWS_REGISTRY_KEYS) {
    try {
      execFileSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestFile, "/f"], { stdio: "ignore" });
    } catch (e) {
      fail(`Impossibile scrivere la chiave di registro ${key}: ${(e as Error).message}`);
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
    fail("Nessun browser Chromium trovato per registrare l'host. Cartelle controllate:\n  " + candidates.map((c) => c.requires).join("\n  "));
  }
}

fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
const tmpMcp = `${mcpFile}.${process.pid}.tmp`;
fs.writeFileSync(tmpMcp, mcpContent);
fs.renameSync(tmpMcp, mcpFile);

console.log("✔ Host nativo registrato in:\n  " + registered.join("\n  "));
console.log(`✔ Server MCP aggiunto a ${mcpFile}`);
console.log("→ Ricarica l'estensione in chrome://extensions e apri il side panel.");
