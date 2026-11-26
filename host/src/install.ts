import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME } from "../../shared/constants";
import { WINDOWS_REGISTRY_KEYS, isValidExtensionId, launcherScript, manifestDirs, mergeMcpConfig, nativeManifest } from "./install-lib";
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
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.chmodSync(dir, 0o700);

if (!fs.existsSync(tokenPath(home))) {
  fs.writeFileSync(tokenPath(home), crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
}

let copilotPath: string;
try {
  copilotPath = execFileSync(platform === "win32" ? "where" : "which", ["copilot"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
} catch {
  fail("Copilot CLI non trovato nel PATH. Installalo e riprova.");
}
fs.writeFileSync(configPath(home), JSON.stringify({ copilotPath }, null, 2));

const distDir = path.dirname(fileURLToPath(import.meta.url));
const hubJs = path.join(distDir, "hub.js");
const mcpJs = path.join(distDir, "browser-mcp.js");

const launcher = launcherScript(platform, process.execPath, hubJs);
const launcherPath = path.join(dir, launcher.fileName);
fs.writeFileSync(launcherPath, launcher.content, { mode: 0o755 });

const manifest = JSON.stringify(nativeManifest(launcherPath, extensionId), null, 2);
const registered: string[] = [];
if (platform === "win32") {
  const manifestFile = path.join(dir, `${HOST_NAME}.json`);
  fs.writeFileSync(manifestFile, manifest);
  for (const key of WINDOWS_REGISTRY_KEYS) {
    execFileSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestFile, "/f"], { stdio: "ignore" });
    registered.push(key);
  }
} else {
  for (const d of manifestDirs(platform, home)) {
    if (!fs.existsSync(path.dirname(d))) continue;
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `${HOST_NAME}.json`), manifest);
    registered.push(d);
  }
}
if (registered.length === 0) fail("Nessun browser Chromium trovato per registrare l'host.");

const mcpFile = path.join(home, ".copilot", "mcp-config.json");
fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
const existing = fs.existsSync(mcpFile) ? fs.readFileSync(mcpFile, "utf8") : undefined;
fs.writeFileSync(mcpFile, mergeMcpConfig(existing, { command: process.execPath, args: [mcpJs] }));

console.log("✔ Host nativo registrato in:\n  " + registered.join("\n  "));
console.log(`✔ Server MCP aggiunto a ${mcpFile}`);
console.log("→ Ricarica l'estensione in chrome://extensions e apri il side panel.");
