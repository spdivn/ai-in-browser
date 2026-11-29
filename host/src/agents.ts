import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** What --agent accepts. Checked before it reaches a command line (a shell one, on Windows). */
export const isAgentName = (name: string): boolean => /^[\w.-]+(:[\w.-]+)?$/.test(name);

/** Names of the agent files (`*.md`, `*.agent.md`) in a folder; empty when the folder cannot be read. */
function markdownNames(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.replace(/(\.agent)?\.md$/, ""));
  } catch {
    return [];
  }
}

/** Names of the subfolders of a folder; empty when it cannot be read. */
function folders(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** The custom agents Copilot can be started with: personal, of the working folder, and of installed plugins. */
export function listAgents(cwd: string, home = process.env.COPILOT_HOME ?? path.join(os.homedir(), ".copilot")): string[] {
  const plugins = path.join(home, "installed-plugins");
  const fromPlugins = folders(plugins).flatMap((market) =>
    folders(path.join(plugins, market)).flatMap((plugin) => markdownNames(path.join(plugins, market, plugin, "agents")).map((a) => `${plugin}:${a}`)),
  );
  const all = [...markdownNames(path.join(home, "agents")), ...markdownNames(path.join(cwd, ".github", "agents")), ...fromPlugins];
  return [...new Set(all)].filter(isAgentName).sort().slice(0, 100);
}
