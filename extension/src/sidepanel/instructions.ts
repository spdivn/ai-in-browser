/** What the user wants Copilot to always know: everywhere, or while on a site. */
export interface Instructions {
  global: string;
  sites: { host: string; text: string }[];
}

export const NO_INSTRUCTIONS: Instructions = { global: "", sites: [] };
export const MAX_SITE_INSTRUCTIONS = 30;
export const MAX_INSTRUCTION_CHARS = 4000;

/** Adds the instructions of a site, replacing the ones it already had. */
export function saveSiteInstruction(config: Instructions, host: string, text: string): Instructions {
  const sites = [...config.sites.filter((s) => s.host !== host), { host, text: text.slice(0, MAX_INSTRUCTION_CHARS) }];
  return { ...config, sites: sites.slice(-MAX_SITE_INSTRUCTIONS) };
}

/**
 * The instructions not yet sent in this session that apply on `host` (subdomains included), with the keys to remember
 * once they are sent.
 */
export function dueInstructions(config: Instructions, host: string | undefined, sent: ReadonlySet<string>): { text: string; keys: string[] } | undefined {
  const parts: { key: string; text: string }[] = [];
  const global = config.global.trim();
  if (global) parts.push({ key: `global:${global}`, text: global });
  for (const site of config.sites) {
    if (host && (host === site.host || host.endsWith(`.${site.host}`))) {
      parts.push({ key: `${site.host}:${site.text}`, text: `${site.host}: ${site.text}` });
    }
  }
  const due = parts.filter((p) => !sent.has(p.key));
  return due.length ? { text: due.map((p) => p.text).join("\n"), keys: due.map((p) => p.key) } : undefined;
}
