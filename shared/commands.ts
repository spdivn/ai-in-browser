export interface CommandInfo {
  name: string;
  description: string;
  hint?: string;
}

/**
 * Copilot CLI commands the panel neither lists nor sends: they change Copilot's own permissions, share or schedule
 * work, or need the local tools the panel session runs without.
 */
export const BLOCKED_COMMANDS: ReadonlySet<string> = new Set([
  "allow-all",
  "permissions",
  "autopilot",
  "remote",
  "share",
  "every",
  "after",
  "fleet",
  "plugin",
  "mcp",
  "sandbox",
  "reset-allowed-tools",
  "add-dir",
  "cwd",
  "skills",
  "init",
  "index",
  "blame",
  "list-dirs",
  "subconscious",
  "chronicle",
  "review",
  "security-review",
  "rubber-duck",
  "research",
  "yolo",
  "terminal-setup",
  "login",
  "logout",
  "exit",
  "quit",
]);

/** The usable commands of an ACP `available_commands_update`, without the blocked ones. */
export function parseCommands(available: unknown): CommandInfo[] {
  if (!Array.isArray(available)) return [];
  const out: CommandInfo[] = [];
  for (const c of available as { name?: unknown; description?: unknown; input?: { hint?: unknown } | null }[]) {
    if (typeof c?.name !== "string" || !c.name || BLOCKED_COMMANDS.has(c.name)) continue;
    const hint = typeof c.input?.hint === "string" && c.input.hint ? c.input.hint : undefined;
    out.push({ name: c.name, description: typeof c.description === "string" ? c.description : "", ...(hint ? { hint } : {}) });
  }
  return out;
}

/** The name of the blocked command `text` starts with, if any. */
export function blockedCommand(text: string): string | undefined {
  const name = /^\/([^\s/]+)/.exec(text.trimStart())?.[1];
  return name && BLOCKED_COMMANDS.has(name) ? name : undefined;
}
