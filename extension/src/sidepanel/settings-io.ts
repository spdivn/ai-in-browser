import { addToAllowlist, addToBlocklist, type PermissionState } from "../background/permissions";
import type { Lang } from "../i18n";
import { MAX_INSTRUCTION_CHARS, saveSiteInstruction, type Instructions } from "./instructions";
import { isValidName, savePrompt, type SavedPrompt } from "./saved-prompts";
import { PRESETS, type ThemeSettings } from "./theme";

/** The settings that move between browsers. The permission mode is deliberately not one of them. */
export interface Backup {
  savedPrompts: SavedPrompt[];
  instructions: Instructions;
  allowlist: string[];
  blocklist: string[];
  theme?: ThemeSettings;
  lang?: Lang;
}

const APP = "copilot-in-browser";

export const exportBackup = (backup: Backup): string => `${JSON.stringify({ app: APP, version: 1, ...backup }, null, 2)}\n`;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const HOST = /^(?=.{3,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const hosts = (v: unknown) => [...new Set(list(v).filter((h): h is string => typeof h === "string" && HOST.test(h)))];
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const COLOR = /^#[0-9a-f]{6}$/i;

function themeOf(v: unknown): ThemeSettings | undefined {
  if (!isObject(v) || !isObject(v.custom)) return undefined;
  const { scheme, preset, contrast, custom } = v;
  const { from, to } = custom as Record<string, unknown>;
  if (!["system", "light", "dark"].includes(scheme as string)) return undefined;
  if (typeof preset !== "string" || (preset !== "custom" && !Object.hasOwn(PRESETS, preset))) return undefined;
  if (typeof from !== "string" || typeof to !== "string" || !COLOR.test(from) || !COLOR.test(to)) return undefined;
  return { scheme: scheme as ThemeSettings["scheme"], preset, contrast: contrast === true, custom: { from, to } };
}

/** Reads an exported file, keeping only what is well formed. Undefined when it is not one of ours. */
export function parseBackup(source: string): Backup | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!isObject(raw) || raw.app !== APP) return undefined;
  const instructions = isObject(raw.instructions) ? raw.instructions : {};
  const theme = themeOf(raw.theme);
  return {
    savedPrompts: list(raw.savedPrompts).flatMap((p) =>
      isObject(p) && typeof p.name === "string" && isValidName(p.name) && typeof p.text === "string" && p.text.trim()
        ? [{ name: p.name, text: p.text.slice(0, 10_000) }]
        : [],
    ),
    instructions: {
      global: text(instructions.global, MAX_INSTRUCTION_CHARS),
      sites: list(instructions.sites).flatMap((s) =>
        isObject(s) && typeof s.host === "string" && HOST.test(s.host) && text(s.text, MAX_INSTRUCTION_CHARS)
          ? [{ host: s.host, text: text(s.text, MAX_INSTRUCTION_CHARS) }]
          : [],
      ),
    },
    allowlist: hosts(raw.allowlist),
    blocklist: hosts(raw.blocklist),
    ...(theme ? { theme } : {}),
    ...(raw.lang === "it" || raw.lang === "en" ? { lang: raw.lang } : {}),
  };
}

/** Adds the imported settings to the current ones. A site excluded here stays excluded. */
export function mergeBackup(
  current: { savedPrompts: SavedPrompt[]; instructions: Instructions; perm: PermissionState },
  incoming: Backup,
): { savedPrompts: SavedPrompt[]; instructions: Instructions; perm: PermissionState } {
  const savedPrompts = incoming.savedPrompts.reduce((all, p) => savePrompt(all, p.name, p.text), current.savedPrompts);
  const instructions = incoming.instructions.sites.reduce((all, s) => saveSiteInstruction(all, s.host, s.text), {
    ...current.instructions,
    global: incoming.instructions.global || current.instructions.global,
  });
  const excluded = new Set(current.perm.blocklist ?? []);
  let perm = incoming.allowlist.filter((h) => !excluded.has(h)).reduce(addToAllowlist, current.perm);
  perm = incoming.blocklist.reduce(addToBlocklist, perm);
  return { savedPrompts, instructions, perm };
}
