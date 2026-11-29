import type { CommandInfo } from "../../../shared/commands";
import type { ModelInfo } from "../../../shared/protocol";
import type { SavedPrompt } from "./saved-prompts";

export interface MenuEntry {
  kind: "saved" | "command" | "tab" | "arg" | "hint";
  /** For "tab": the tab to attach. */
  tabId?: number;
  /** For "arg": the command being completed and the value picked ("" runs it without one). */
  command?: string;
  arg?: string;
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
  /** How well a name matches what was typed: prefix first, then anywhere, -1 for no match. */
  const rank = (name: string) => {
    const n = name.toLowerCase();
    return n.startsWith(q) ? 0 : n.includes(q) ? 1 : -1;
  };
  /** The matching items, best matches first. */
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

const TYPING_ARG = /^\/([^\s/]+) ([^\n]*)$/;
const ALTERNATIVES = /^(\[)?\s*([\w-]+(?:\s*\|\s*[\w-]+)+)\s*\]?$/;

/**
 * What a command's argument can be picked from, because Copilot's own pickers only exist in its terminal UI: the models
 * for `/model`, otherwise the alternatives listed in the hint (`[on|off|show]`; in brackets the argument is optional).
 */
export function argChoices(name: string, commands: readonly CommandInfo[], models: readonly ModelInfo[]): MenuEntry[] {
  const command = commands.find((c) => c.name === name);
  if (!command) return [];
  /** A menu entry for one argument of a command. */
  const entry = (arg: string, label: string, detail: string): MenuEntry => ({ kind: "arg", command: name, arg, name: label, detail });
  if (name === "model") return models.map((m) => entry(m.id, m.name, m.description ?? m.id));
  const [, optional, list] = ALTERNATIVES.exec(command.hint ?? "") ?? [];
  if (!list) return [];
  const values = list.split("|").map((v) => v.trim());
  return [...(optional ? [""] : []), ...values].map((v) => entry(v, v || `/${name}`, v ? `/${name} ${v}` : command.description));
}

/** The choices matching the argument being typed after `/command `. */
export function argEntries(input: string, saved: readonly SavedPrompt[], commands: readonly CommandInfo[], models: readonly ModelInfo[]): MenuEntry[] {
  const [, name, typed] = TYPING_ARG.exec(input) ?? [];
  if (!name || saved.some((p) => p.name === name)) return [];
  const q = typed!.trim().toLowerCase();
  return argChoices(name, commands, models).filter((e) => !q || `${e.arg} ${e.name}`.toLowerCase().includes(q));
}

/** Commands that fail, or do nothing, without a text after them (checked on Copilot CLI 1.0.117). */
const NEEDS_TEXT = /^\/(rename|session rename|plan)\s*$/;

/** The command `input` still has to be given a text for, without its trailing spaces. */
export function missingArgument(input: string, saved: readonly SavedPrompt[], commands: readonly CommandInfo[]): "rename" | "plan" | undefined {
  const typed = NEEDS_TEXT.exec(input)?.[1];
  if (!typed) return undefined;
  const name = typed.split(" ")[0]!;
  if (!commands.some((c) => c.name === name) || saved.some((p) => p.name === name)) return undefined;
  return typed === "plan" ? "plan" : "rename";
}
