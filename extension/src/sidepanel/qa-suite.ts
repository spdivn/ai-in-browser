/** A QA suite: cases run one after the other in the chat, each judged by Copilot. */
export interface QaCase {
  action: string;
  expected: string;
}

export interface QaSuite {
  name: string;
  cases: QaCase[];
}

export interface QaResult extends QaCase {
  passed: boolean;
  reason: string;
}

export const MAX_CASES = 30;

/** One case per line: "what to do => what must happen". Lines without "=>" are ignored. */
export function parseCases(text: string): QaCase[] {
  return text
    .split("\n")
    .flatMap((line) => {
      const [action, ...rest] = line.split("=>");
      const expected = rest.join("=>").trim();
      return action?.trim() && expected ? [{ action: action.trim(), expected }] : [];
    })
    .slice(0, MAX_CASES);
}

export const casesText = (cases: QaCase[]): string => cases.map((c) => `${c.action} => ${c.expected}`).join("\n");

export const casePrompt = (c: QaCase, n: number, total: number): string =>
  [
    `Caso di test ${n} di ${total}.`,
    `Azione: ${c.action}`,
    `Risultato atteso: ${c.expected}`,
    "Esegui l'azione con gli strumenti del browser, poi controlla sulla pagina se il risultato atteso si verifica.",
    "Chiudi la risposta con una sola riga: ESITO: PASS oppure ESITO: FAIL, seguita da « - » e il motivo in breve.",
  ].join("\n");

/** The verdict line of an answer. No verdict is a failure: a test never passes by silence. */
export function verdictOf(answer: string): { passed: boolean; reason: string } {
  const found = [...answer.matchAll(/ESITO:\s*\**\s*(PASS|FAIL)\**\s*(?:[-–—:]\s*(.*))?/gi)].at(-1);
  if (!found) return { passed: false, reason: "Nessun esito nella risposta." };
  return { passed: found[1]!.toUpperCase() === "PASS", reason: found[2]?.trim() ?? "" };
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");

export function suiteReport(suite: QaSuite, results: QaResult[], at: Date): string {
  const passed = results.filter((r) => r.passed).length;
  return [
    `# Suite «${suite.name}»`,
    "",
    `${at.toISOString()} · ${passed} superati su ${suite.cases.length}${results.length < suite.cases.length ? ` (interrotta dopo ${results.length})` : ""}`,
    "",
    "Gli esiti sono il giudizio di Copilot sulla pagina: controlla i fallimenti prima di segnalarli.",
    "",
    "| # | Azione | Atteso | Esito | Motivo |",
    "|---|---|---|---|---|",
    ...results.map((r, i) => `| ${i + 1} | ${cell(r.action)} | ${cell(r.expected)} | ${r.passed ? "PASS" : "FAIL"} | ${cell(r.reason)} |`),
    "",
  ].join("\n");
}
