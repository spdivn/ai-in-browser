import path from "node:path";
import { HOST_NAME, MCP_SERVER_NAME } from "../../shared/constants";

export function nativeManifest(launcherPath: string, extensionId: string) {
  return {
    name: HOST_NAME,
    description: "Copilot in Browser native host",
    path: launcherPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`],
  };
}

export function manifestDirs(platform: NodeJS.Platform, home: string): string[] {
  if (platform === "linux") {
    return ["google-chrome", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser"].map((b) => path.posix.join(home, ".config", b, "NativeMessagingHosts"));
  }
  if (platform === "darwin") {
    return ["Google/Chrome", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser"].map((b) => path.posix.join(home, "Library", "Application Support", b, "NativeMessagingHosts"));
  }
  return [];
}

export const WINDOWS_REGISTRY_KEYS = ["Google\\Chrome", "Chromium", "Microsoft\\Edge", "BraveSoftware\\Brave-Browser"].map(
  (b) => `HKCU\\Software\\${b}\\NativeMessagingHosts\\${HOST_NAME}`,
);

export function launcherScript(platform: NodeJS.Platform, nodePath: string, scriptPath: string): { fileName: string; content: string } {
  if (platform === "win32") {
    return { fileName: `${path.win32.basename(scriptPath, ".js")}.bat`, content: `@echo off\r\n"${nodePath}" "${scriptPath}" %*\r\n` };
  }
  return { fileName: `${path.posix.basename(scriptPath, ".js")}.sh`, content: `#!/bin/sh\nexec "${nodePath}" "${scriptPath}" "$@"\n` };
}

export function mergeMcpConfig(existing: string | undefined, entry: { command: string; args: string[] }): string {
  const cfg = existing ? JSON.parse(existing) : {};
  cfg.mcpServers ??= {};
  cfg.mcpServers[MCP_SERVER_NAME] = { type: "local", command: entry.command, args: entry.args, tools: ["*"] };
  return JSON.stringify(cfg, null, 2) + "\n";
}

export function isValidExtensionId(id: string | undefined): id is string {
  return !!id && /^[a-p]{32}$/.test(id);
}
