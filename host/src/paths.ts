import os from "node:os";
import path from "node:path";

/** Folder that holds the host's token, config, socket and log. */
export function appDir(home = os.homedir()): string {
  return path.join(home, ".copilot-in-browser");
}

/** Where the hub listens: a socket file in the app folder, or a per-user named pipe on Windows. */
export function socketPath(platform: NodeJS.Platform = process.platform, home = os.homedir(), user = os.userInfo().username): string {
  if (platform === "win32") return `\\\\.\\pipe\\copilot-in-browser-${user}`;
  return path.posix.join(home, ".copilot-in-browser", "hub.sock");
}

/** The socket only the hub with this pid listens on: its panel's copilot uses it, so a newer hub of another browser cannot take it over. */
export function hubSocketPath(pid: number, platform: NodeJS.Platform = process.platform, home = os.homedir(), user = os.userInfo().username): string {
  if (platform === "win32") return `\\\\.\\pipe\\copilot-in-browser-${user}-${pid}`;
  return path.posix.join(home, ".copilot-in-browser", `hub-${pid}.sock`);
}

/** File with the secret that MCP clients must present to the hub. */
export const tokenPath = (home = os.homedir()) => path.join(appDir(home), "token");
/** File where setup records the path of `copilot` and the user's PATH. */
export const configPath = (home = os.homedir()) => path.join(appDir(home), "config.json");
/** The hub's log file. */
export const logPath = (home = os.homedir()) => path.join(appDir(home), "hub.log");
