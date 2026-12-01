import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/** The absolute path of an existing folder the user typed after /folder (`~` is the home folder, relative paths start from `base`); undefined when there is none. */
export function resolveFolder(raw: string, base: string, home = homedir()): string | undefined {
  const typed = raw.trim();
  if (!typed) return undefined;
  const expanded = typed === "~" ? home : /^~[\\/]/.test(typed) ? join(home, typed.slice(2)) : typed;
  const path = isAbsolute(expanded) ? resolve(expanded) : resolve(base, expanded);
  try {
    return statSync(path).isDirectory() ? path : undefined;
  } catch {
    return undefined;
  }
}
