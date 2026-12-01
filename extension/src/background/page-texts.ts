import { t, type Key } from "../i18n";
import { BACKGROUND_EN } from "../locales/background";

/** Texts a serialized page script writes, by key: those scripts cannot import the dictionaries. */
export type PageTexts = Record<string, string>;

/** The texts of page scripts and audit reports in the current language, to pass to them as an argument. */
export function pageTexts(): PageTexts {
  return Object.fromEntries(
    Object.keys(BACKGROUND_EN)
      .filter((k) => k.startsWith("ps.") || k.startsWith("audit."))
      .map((k) => [k, t(k as Key)]),
  );
}
