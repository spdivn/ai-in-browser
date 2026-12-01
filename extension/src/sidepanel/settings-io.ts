import { addToAllowlist, addToBlocklist, type PermissionState } from "../background/permissions";
import type { Lang } from "../i18n";
import { saveProfile, type Profile } from "./profiles";
import { MAX_CASES, type QaSuite, startUrl } from "./qa-suite";
import { MAX_INSTRUCTION_CHARS, saveSiteInstruction, type Instructions } from "./instructions";
import { isValidName, savePrompt, type SavedPrompt } from "./saved-prompts";
import { PRESETS, type ThemeSettings } from "./theme";

/** The settings that move between browsers. The permission mode is deliberately not one of them. */
export interface Backup {
  savedPrompts: SavedPrompt[];
  instructions: Instructions;
  allowlist: string[];
  blocklist: string[];
  qaSuites: QaSuite[];
  profiles: Profile[];
  theme?: ThemeSettings;
  lang?: Lang;
}

const APP = "copilot-in-browser";

/** The settings file content. */
export const exportBackup = (backup: Backup): string => `${JSON.stringify({ app: APP, version: 1, ...backup }, null, 2)}\n`;

/** Whether a value is a plain object. */
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** The value if it is an array, otherwise an empty one. */
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const HOST = /^(?=.{3,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** The valid, unique host names of an imported list. */
const hosts = (v: unknown) => [...new Set(list(v).filter((h): h is string => typeof h === "string" && HOST.test(h)))];
/** An imported string, truncated; empty when it is not one. */
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const COLOR = /^#[0-9a-f]{6}$/i;

/** The imported theme, or undefined when it is not valid. */
function themeOf(v: unknown): ThemeSettings | undefined {
  if (!isObject(v) || !isObject(v.custom)) return undefined;
  const { scheme, preset, contrast, custom } = v;
  const { from, to } = custom as Record<string, unknown>;
  if (!["system", "light", "dark"].includes(scheme as string)) return undefined;
  if (typeof preset !== "string" || (preset !== "custom" && !Object.hasOwn(PRESETS, preset))) return undefined;
  if (typeof from !== "string" || typeof to !== "string" || !COLOR.test(from) || !COLOR.test(to)) return undefined;
  return { scheme: scheme as ThemeSettings["scheme"], preset, contrast: contrast === true, custom: { from, to } };
}

/** One line: that is how a case is edited. */
const line = (v: unknown, max: number) => text(v, max).replace(/\s+/g, " ").trim();

/** The well formed QA suites of an imported file. */
const suitesOf = (v: unknown): QaSuite[] =>
  list(v).flatMap((s) => {
    if (!isObject(s)) return [];
    const name = line(s.name, 100);
    const cases = list(s.cases)
      .flatMap((c) => {
        if (!isObject(c)) return [];
        const action = line(c.action, 1000);
        const expected = line(c.expected, 1000);
        const checks = list(c.checks)
          .map((x) => line(x, 500))
          .filter(Boolean);
        return action && expected ? [{ action, expected, ...(checks.length ? { checks } : {}) }] : [];
      })
      .slice(0, MAX_CASES);
    const url = startUrl(line(s.url, 2000));
    return name && cases.length ? [{ name, ...(url ? { url } : {}), cases }] : [];
  });

/** The same shape the host accepts for --agent. */
const AGENT = /^[\w.-]+(:[\w.-]+)?$/;

/** The well formed project profiles of an imported file. */
const profilesOf = (v: unknown): Profile[] =>
  list(v).flatMap((p) => {
    if (!isObject(p)) return [];
    const name = line(p.name, 100);
    if (!name) return [];
    const agent = text(p.agent, 100);
    const tier = text(p.contextTier, 20);
    return [
      {
        name,
        // `cwd` is what older exports called it.
        folder: line(p.folder ?? p.cwd, 500),
        agent: AGENT.test(agent) ? agent : "",
        contextTier: tier === "default" || tier === "long_context" ? tier : "",
        browserOnly: p.browserOnly === true,
        allowlist: hosts(p.allowlist),
      },
    ];
  });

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
    qaSuites: suitesOf(raw.qaSuites),
    profiles: profilesOf(raw.profiles),
    ...(theme ? { theme } : {}),
    ...(raw.lang === "it" || raw.lang === "en" ? { lang: raw.lang } : {}),
  };
}

/** What an import changes besides theme and language. */
export interface Stored {
  savedPrompts: SavedPrompt[];
  instructions: Instructions;
  perm: PermissionState;
  qaSuites: QaSuite[];
  profiles: Profile[];
}

/** Adds the imported settings to the current ones, by name. A site excluded here stays excluded. */
export function mergeBackup(current: Stored, incoming: Backup): Stored {
  const savedPrompts = incoming.savedPrompts.reduce((all, p) => savePrompt(all, p.name, p.text), current.savedPrompts);
  const instructions = incoming.instructions.sites.reduce((all, s) => saveSiteInstruction(all, s.host, s.text), {
    ...current.instructions,
    global: incoming.instructions.global || current.instructions.global,
  });
  const excluded = new Set(current.perm.blocklist ?? []);
  let perm = incoming.allowlist.filter((h) => !excluded.has(h)).reduce(addToAllowlist, current.perm);
  perm = incoming.blocklist.reduce(addToBlocklist, perm);
  const qaSuites = incoming.qaSuites.reduce((all, suite) => [...all.filter((s) => s.name !== suite.name), suite], current.qaSuites);
  const profiles = incoming.profiles.reduce(saveProfile, current.profiles);
  return { savedPrompts, instructions, perm, qaSuites, profiles };
}
