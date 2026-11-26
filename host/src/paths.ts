import os from "node:os";
import path from "node:path";

export function appDir(home = os.homedir()): string {
  return path.join(home, ".copilot-in-browser");
}

export function socketPath(platform: NodeJS.Platform = process.platform, home = os.homedir(), user = os.userInfo().username): string {
  if (platform === "win32") return `\\\\.\\pipe\\copilot-in-browser-${user}`;
  return path.posix.join(home, ".copilot-in-browser", "hub.sock");
}

export const tokenPath = (home = os.homedir()) => path.join(appDir(home), "token");
export const configPath = (home = os.homedir()) => path.join(appDir(home), "config.json");
export const logPath = (home = os.homedir()) => path.join(appDir(home), "hub.log");
