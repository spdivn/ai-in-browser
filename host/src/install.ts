import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME } from "../../shared/constants";
import {
  WINDOWS_REGISTRY_KEYS,
  extensionIdFromKey,
  isValidExtensionId,
  launcherScript,
  manifestDirs,
  mergeMcpConfig,
  nativeManifest,
  pickWindowsExecutable,
  userPath,
} from "./install-lib";
import { appDir, configPath, tokenPath } from "./paths";

/** Prints an installation error and exits with status 1. */
function fail(msg: string): never {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

const distDir = path.dirname(fileURLToPath(import.meta.url));

/** The manifest "key" pins the ID of the unpacked extension, so no argument is needed; --extension-id overrides it. */
function resolveExtensionId(argv: string[]): string {
  if (argv.includes("--extension-id")) {
    const id = argv[argv.indexOf("--extension-id") + 1];
    if (!isValidExtensionId(id)) fail("Uso: npm run setup [-- --extension-id <ID mostrato in chrome://extensions>]");
    return id;
  }
  try {
    const { key } = JSON.parse(fs.readFileSync(path.join(distDir, "..", "extension", "manifest.json"), "utf8")) as { key?: string };
    if (key) return extensionIdFromKey(key);
  } catch {
    // Fall through to the error below.
  }
  fail("Impossibile ricavare l'ID dell'estensione da dist/extension/manifest.json: esegui `npm run setup` oppure passa --extension-id <ID>.");
}

const extensionId = resolveExtensionId(process.argv.slice(2));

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
  fail(
    platform === "win32"
      ? "Copilot CLI (.exe/.cmd/.bat) non trovato nel PATH. Installalo e riprova."
      : "Copilot CLI non trovato nel PATH. Installalo e riprova.",
  );
}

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

fs.writeFileSync(configPath(home), JSON.stringify({ copilotPath, path: userPath(process.env.PATH, path.delimiter) }, null, 2));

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

console.log(`✔ ID estensione: ${extensionId}`);
console.log("✔ Host nativo registrato in:\n  " + registered.join("\n  "));
console.log(`✔ Server MCP aggiunto a ${mcpFile}`);
console.log("→ Ricarica l'estensione in chrome://extensions e apri il side panel.");
