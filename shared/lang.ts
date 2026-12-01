export type Lang = "en" | "it";

/** The language of a Node process (host CLI, hub before the extension says otherwise): Italian for an Italian locale, English otherwise. */
export function envLang(env: Record<string, string | undefined> = process.env): Lang {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || env.LANGUAGE || "";
  return locale.toLowerCase().startsWith("it") ? "it" : "en";
}
