import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEV_EXTENSION_ID, HOST_NAME, MCP_SERVER_NAME, STORE_EXTENSION_ID } from "../../shared/constants";
import { t } from "./i18n";

/** Joins PATH lists keeping first occurrences; empty entries are dropped. */
export function mergePath(delimiter: string, lists: (string | undefined)[]): string {
  return [...new Set(lists.flatMap((l) => (l ?? "").split(delimiter)).filter(Boolean))].join(delimiter);
}

/** The user's PATH without the `node_modules/.bin` and node-gyp entries that `npm run` prepends. */
export function userPath(envPath: string | undefined, delimiter: string): string {
  return mergePath(
    delimiter,
    (envPath ?? "").split(delimiter).filter((p) => !/node_modules[\\/]\.bin|node-gyp-bin/.test(p)),
  );
}

/** The Native Messaging manifest that lets only our extension (its development and Store IDs) start the host. */
export function nativeManifest(launcherPath: string, extensionIds: string[]) {
  return {
    name: HOST_NAME,
    description: "AI Pilot native host (for GitHub Copilot CLI)",
    path: launcherPath,
    type: "stdio",
    allowed_origins: extensionIds.map((id) => `chrome-extension://${id}/`),
  };
}

/** IDs the host must accept: those given with `--extension-id` (repeatable) first, then the development and Store ones; undefined when an argument is not an ID. */
export function extensionIds(argv: string[]): string[] | undefined {
  const given: string[] = [];
  for (let i = argv.indexOf("--extension-id"); i >= 0; i = argv.indexOf("--extension-id", i + 1)) {
    if (!isValidExtensionId(argv[i + 1])) return undefined;
    given.push(argv[i + 1]!);
  }
  return [...new Set([...given, DEV_EXTENSION_ID, STORE_EXTENSION_ID].filter(Boolean))];
}

/** Copies the built host scripts into `destDir` (with a package.json marking them as ES modules), so the install no longer depends on where they were run from. */
export function copyHostFiles(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const f of fs.readdirSync(srcDir)) {
    if (f.endsWith(".js")) fs.copyFileSync(path.join(srcDir, f), path.join(destDir, f));
  }
  fs.writeFileSync(path.join(destDir, "package.json"), JSON.stringify({ type: "module" }) + "\n");
}

/** `dir` is where the manifest goes; it is used only if `requires` (the browser's profile root) exists. */
export function manifestDirs(platform: NodeJS.Platform, home: string): { dir: string; requires: string }[] {
  if (platform === "linux") {
    const cfg = ["google-chrome", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser"].map((b) => {
      const root = path.posix.join(home, ".config", b);
      return { dir: path.posix.join(root, "NativeMessagingHosts"), requires: root };
    });
    const snap = path.posix.join(home, "snap", "chromium");
    return [...cfg, { dir: path.posix.join(snap, "common", "chromium", "NativeMessagingHosts"), requires: snap }];
  }
  if (platform === "darwin") {
    return ["Google/Chrome", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser"].map((b) => {
      const root = path.posix.join(home, "Library", "Application Support", b);
      return { dir: path.posix.join(root, "NativeMessagingHosts"), requires: root };
    });
  }
  return [];
}

const WINDOWS_BROWSERS = ["Google\\Chrome", "Chromium", "Microsoft\\Edge", "BraveSoftware\\Brave-Browser"];
/** The per-browser registry keys that register a host under `name`. */
export const windowsRegistryKeys = (name: string) => WINDOWS_BROWSERS.map((b) => `HKCU\\Software\\${b}\\NativeMessagingHosts\\${name}`);
export const WINDOWS_REGISTRY_KEYS = windowsRegistryKeys(HOST_NAME);

/** Quotes a string for a POSIX shell script. */
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** Escapes percent signs for a Windows batch file. */
const batEscape = (s: string) => s.replace(/%/g, "%%");

/** Launcher pins the absolute node path and prepends its dir to PATH (Chrome's PATH may lack nvm's node, needed by `#!/usr/bin/env node`). */
export function launcherScript(platform: NodeJS.Platform, nodePath: string, scriptPath: string): { fileName: string; content: string } {
  if (platform === "win32") {
    const nodeDir = path.win32.dirname(nodePath);
    return {
      fileName: `${path.win32.basename(scriptPath, ".js")}.bat`,
      content: `@echo off\r\nset "PATH=${batEscape(nodeDir)};%PATH%"\r\n"${batEscape(nodePath)}" "${batEscape(scriptPath)}" %*\r\n`,
    };
  }
  const nodeDir = path.posix.dirname(nodePath);
  return {
    fileName: `${path.posix.basename(scriptPath, ".js")}.sh`,
    content: `#!/bin/sh\nexport PATH=${shQuote(nodeDir)}:"$PATH"\nexec ${shQuote(nodePath)} ${shQuote(scriptPath)} "$@"\n`,
  };
}

/** Whether a value is a plain JSON object. */
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Adds our server to Copilot's MCP configuration, keeping the others; refuses a file that is not valid JSON. */
export function mergeMcpConfig(existing: string | undefined, entry: { command: string; args: string[] }, fileName = "mcp-config.json"): string {
  const text = existing?.trim();
  let cfg: unknown = {};
  if (text) {
    try {
      cfg = JSON.parse(text);
    } catch (e) {
      throw new Error(t("config.invalidJson", { file: fileName, error: (e as Error).message }), { cause: e });
    }
  }
  if (!isPlainObject(cfg)) throw new Error(t("config.rootNotObject", { file: fileName }));
  if (cfg.mcpServers === undefined) cfg.mcpServers = {};
  if (!isPlainObject(cfg.mcpServers)) throw new Error(t("config.serversNotObject", { file: fileName }));
  cfg.mcpServers[MCP_SERVER_NAME] = { type: "local", command: entry.command, args: entry.args, tools: ["*"] };
  return JSON.stringify(cfg, null, 2) + "\n";
}

/** Removes our server from an MCP config; undefined when there is nothing to remove. */
export function removeMcpServer(existing: string | undefined, fileName = "mcp-config.json"): string | undefined {
  if (!existing?.trim()) return undefined;
  let cfg: unknown;
  try {
    cfg = JSON.parse(existing);
  } catch (e) {
    throw new Error(t("config.removeInvalidJson", { file: fileName, error: (e as Error).message, server: MCP_SERVER_NAME }), { cause: e });
  }
  if (!isPlainObject(cfg) || !isPlainObject(cfg.mcpServers) || !(MCP_SERVER_NAME in cfg.mcpServers)) return undefined;
  delete cfg.mcpServers[MCP_SERVER_NAME];
  return JSON.stringify(cfg, null, 2) + "\n";
}

/** Picks the runnable copilot from `where copilot` output: first .exe, else .cmd/.bat (skips the extensionless npm shim). */
export function pickWindowsExecutable(whereOutput: string): string | undefined {
  const lines = whereOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.find((l) => /\.exe$/i.test(l)) ?? lines.find((l) => /\.(cmd|bat)$/i.test(l));
}

/** Whether a string has the shape of a Chrome extension ID. */
export function isValidExtensionId(id: string | undefined): id is string {
  return !!id && /^[a-p]{32}$/.test(id);
}

/** Chromium derives an extension's ID from its manifest "key": sha256 of the DER public key, first 32 hex digits mapped 0-f → a-p. */
export function extensionIdFromKey(base64Key: string): string {
  const hex = createHash("sha256").update(Buffer.from(base64Key, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join("");
}
