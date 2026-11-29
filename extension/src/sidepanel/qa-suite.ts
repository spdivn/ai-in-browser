/** A QA suite: cases run one after the other in the chat, judged by Copilot and by its assertions. */
export interface QaCase {
  action: string;
  expected: string;
  /** Checks the user wrote after "??": run by the system, not chosen by the model. */
  checks?: string[];
}

export interface QaSuite {
  name: string;
  cases: QaCase[];
}

export interface QaResult extends QaCase {
  passed: boolean;
  reason: string;
  /** What the outcome rests on: the user's checks, the model's assertions, or its judgment alone. */
  by: "controlli" | "verifica" | "giudizio";
}

export const MAX_CASES = 30;

/** Reads one case per line, "what to do => what must happen ?? check ?? check"; lines without "=>" are ignored. */
export function parseCases(text: string): QaCase[] {
  return text
    .split("\n")
    .flatMap((line) => {
      const [action, ...rest] = line.split("=>");
      const [expected, ...checks] = rest
        .join("=>")
        .split("??")
        .map((p) => p.trim());
      const found = checks.filter(Boolean);
      return action?.trim() && expected ? [{ action: action.trim(), expected, ...(found.length ? { checks: found } : {}) }] : [];
    })
    .slice(0, MAX_CASES);
}

/** Writes cases back in the form parseCases reads. */
export const casesText = (cases: QaCase[]): string => cases.map((c) => [`${c.action} => ${c.expected}`, ...(c.checks ?? [])].join(" ?? ")).join("\n");

/** Turns a written check into browser_assert arguments; undefined when it is not one. */
export function checkArgs(check: string): Record<string, string> | undefined {
  if (check === "noConsoleErrors" || check === "noFailedRequests") return { [check]: "true" };
  const found = /^(text|selector|url|gone)\s*=\s*(.+)$/.exec(check.trim());
  if (!found) return undefined;
  const [, kind, value] = found;
  return kind === "gone" ? { text: value!.trim(), state: "gone" } : { [kind!]: value!.trim() };
}

/** Whether console or network must be recorded from before the case runs. */
export const needsRecording = (c: QaCase): boolean => !!c.checks?.some((x) => x === "noConsoleErrors" || x === "noFailedRequests");

export interface CheckResult {
  check: string;
  ok: boolean;
}

/** The prompt that asks Copilot to perform and judge one test case. */
export const casePrompt = (c: QaCase, n: number, total: number): string =>
  [
    `Caso di test ${n} di ${total}.`,
    `Azione: ${c.action}`,
    `Risultato atteso: ${c.expected}`,
    "Esegui l'azione con gli strumenti del browser, poi controlla sulla pagina se il risultato atteso si verifica.",
    "Per tutto ciò che si può controllare (testo, elemento, URL, errori) usa browser_assert: una verifica fallita fa fallire il caso.",
    "Chiudi la risposta con una sola riga: ESITO: PASS oppure ESITO: FAIL, seguita da « - » e il motivo in breve.",
  ].join("\n");

/** The verdict line of an answer. No verdict is a failure: a test never passes by silence. */
export function verdictOf(answer: string): { passed: boolean; reason: string } {
  const found = [...answer.matchAll(/ESITO:\s*\**\s*(PASS|FAIL)\**\s*(?:[-–—:]\s*(.*))?/gi)].at(-1);
  if (!found) return { passed: false, reason: "Nessun esito nella risposta." };
  return { passed: found[1]!.toUpperCase() === "PASS", reason: found[2]?.trim() ?? "" };
}

/**
 * Decides a case. A failed check or assertion fails it whatever the answer says; written checks
 * that did not all run fail it too.
 */
export function caseResult(c: QaCase, answer: string, asserts: boolean[], checks: CheckResult[] = []): QaResult {
  if (c.checks?.length) {
    // One that ran and failed explains more than one that never ran.
    const failed = checks.find((r) => !r.ok)?.check ?? c.checks.find((check) => !checks.some((r) => r.check === check));
    if (failed) return { ...c, passed: false, reason: `Controllo fallito: ${failed}`, by: "controlli" };
  }
  if (asserts.includes(false)) return { ...c, passed: false, reason: "Verifica fallita sulla pagina.", by: "verifica" };
  return { ...c, ...verdictOf(answer), by: c.checks?.length ? "controlli" : asserts.length ? "verifica" : "giudizio" };
}

/** Makes a value safe inside a markdown table cell. */
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");

/** The markdown report of a suite run. */
export function suiteReport(suite: QaSuite, results: QaResult[], at: Date): string {
  const passed = results.filter((r) => r.passed).length;
  return [
    `# Suite «${suite.name}»`,
    "",
    `${at.toISOString()} · ${passed} superati su ${suite.cases.length}${results.length < suite.cases.length ? ` (interrotta dopo ${results.length})` : ""}`,
    "",
    "«controlli»: i controlli scritti nel caso, eseguiti dal sistema. «verifica»: controllato sulla pagina con browser_assert. «giudizio»: è la valutazione di Copilot, controllala prima di fidarti.",
    "",
    "| # | Azione | Atteso | Esito | Come | Motivo |",
    "|---|---|---|---|---|---|",
    ...results.map((r, i) => `| ${i + 1} | ${cell(r.action)} | ${cell(r.expected)} | ${r.passed ? "PASS" : "FAIL"} | ${r.by} | ${cell(r.reason)} |`),
    "",
  ].join("\n");
}
