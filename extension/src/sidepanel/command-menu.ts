import type { CommandInfo } from "../../../shared/commands";
import type { SavedPrompt } from "./saved-prompts";

export interface MenuEntry {
  kind: "saved" | "command" | "tab";
  /** For "tab": the tab to attach. */
  tabId?: number;
  name: string;
  detail: string;
  hint?: string;
}

const TYPING = /^\/([^\s/]*)$/;
const LEADING = /^\/([^\s/]+)(?:\s|$)/;

/**
 * The entries for a lone `/name` being typed: saved prompts first, then Copilot commands; within each group names
 * starting with the typed text come before names that only contain it. Commands shadowed by a saved prompt are left out.
 */
export function menuEntries(input: string, saved: readonly SavedPrompt[], commands: readonly CommandInfo[]): MenuEntry[] {
  const typed = TYPING.exec(input)?.[1];
  if (typed === undefined) return [];
  const q = typed.toLowerCase();
  const rank = (name: string) => {
    const n = name.toLowerCase();
    return n.startsWith(q) ? 0 : n.includes(q) ? 1 : -1;
  };
  const ordered = <T extends { name: string }>(list: readonly T[]) =>
    list
      .map((item, i) => ({ item, i, r: rank(item.name) }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.item);
  const savedNames = new Set(saved.map((p) => p.name));
  return [
    ...ordered(saved).map((p): MenuEntry => ({ kind: "saved", name: p.name, detail: p.text })),
    ...ordered(commands.filter((c) => !savedNames.has(c.name))).map((c): MenuEntry => ({
      kind: "command",
      name: c.name,
      detail: c.description,
      ...(c.hint ? { hint: c.hint } : {}),
    })),
  ];
}

/** True when `text` runs one of Copilot's commands (a saved prompt with the same name wins). */
export function isCopilotCommand(text: string, saved: readonly SavedPrompt[], commands: readonly CommandInfo[]): boolean {
  const name = LEADING.exec(text)?.[1];
  return !!name && !saved.some((p) => p.name === name) && commands.some((c) => c.name === name);
}

export const MAX_TAB_ENTRIES = 8;

/** Open web tabs matching what follows `@`, by title or address. */
export function tabEntries(tabs: readonly { id?: number; title?: string; url?: string }[], query: string): MenuEntry[] {
  const q = query.toLowerCase();
  return tabs
    .filter((t) => t.id !== undefined && /^https?:/i.test(t.url ?? "") && `${t.title} ${t.url}`.toLowerCase().includes(q))
    .slice(0, MAX_TAB_ENTRIES)
    .map((t) => ({ kind: "tab", tabId: t.id!, name: t.title || t.url!, detail: t.url! }));
}
