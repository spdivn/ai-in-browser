/** A QA suite: cases run one after the other in the chat, judged by Copilot and by its assertions. */
import type { ToolResult } from "../../../shared/protocol";
import { redactPersonal } from "../background/redact";

export interface QaCase {
  action: string;
  expected: string;
  /** Checks the user wrote after "??": run by the system, not chosen by the model. */
  checks?: string[];
}

export interface QaSuite {
  name: string;
  /** Opened before the first case, so that a run does not depend on what the tab happens to show. */
  url?: string;
  cases: QaCase[];
}

export interface QaResult extends QaCase {
  passed: boolean;
  reason: string;
  /** What the outcome rests on: the user's checks, the model's assertions, or its judgment alone. */
  by: "controlli" | "verifica" | "giudizio";
  /** The failed checks and what they found. */
  detail?: string[];
  /** Data URL of the page when a case failed. */
  screenshot?: string;
}

export const MAX_CASES = 30;

/** The starting page of a suite, or undefined when the value is not a web address. */
export function startUrl(value: string): string | undefined {
  const url = value.trim();
  return /^https?:\/\/[^\s]+$/i.test(url) ? url : undefined;
}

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
  /** The console errors or failed requests behind a failure. */
  detail?: string[];
}

/** Runs one browser tool, through whatever path the caller has. */
export type ToolCall = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

const MAX_DETAIL_LINES = 10;
const MAX_DETAIL_LINE = 300;

/** Where to look for the reason of a failed check, and which lines of the answer say it. */
const EVIDENCE: Record<string, { tool: string; args: Record<string, string>; line: RegExp }> = {
  noConsoleErrors: { tool: "browser_console", args: {}, line: /^\[(error|exception)\](?!.*\/favicon\.ico\)$)/ },
  noFailedRequests: { tool: "browser_network", args: { failed: "true" }, line: /^#\d+ / },
};

/** The lines that explain a failed check. They go in the report file, so personal data is removed. */
async function evidence(check: string, call: ToolCall): Promise<string[]> {
  const where = EVIDENCE[check];
  if (!where) return [];
  const result = await call(where.tool, where.args);
  if (!result.ok) return [];
  return result.content
    .flatMap((c) => (c.type === "text" ? c.text.split("\n") : []))
    .filter((l) => where.line.test(l))
    .slice(-MAX_DETAIL_LINES)
    .map((l) => redactPersonal(l).slice(0, MAX_DETAIL_LINE));
}

/** Runs the written checks of a case and, for those that fail, collects why. */
export async function runChecks(checks: string[], call: ToolCall): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    const args = checkArgs(check);
    const ok = !!args && (await call("browser_assert", args)).ok;
    const detail = ok ? [] : await evidence(check, call);
    results.push({ check, ok, ...(detail.length ? { detail } : {}) });
  }
  return results;
}

/** The data URL of a screenshot result, if it holds a picture. */
export function screenshotOf(result: ToolResult | undefined): string | undefined {
  const image = result?.ok ? result.content.find((c) => c.type === "image") : undefined;
  return image?.type === "image" ? `data:${image.mimeType};base64,${image.data}` : undefined;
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
  const detail = checks.flatMap((r) => (r.ok ? [] : [r.check, ...(r.detail ?? [])]));
  const result = verdict(c, answer, asserts, checks);
  return detail.length ? { ...result, detail } : result;
}

/** The outcome of a case, without the evidence. */
function verdict(c: QaCase, answer: string, asserts: boolean[], checks: CheckResult[]): QaResult {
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

/** What is known about one failed case: its failed checks and the page's picture. */
function failure(r: QaResult, n: number): string[] {
  if (r.passed || (!r.detail && !r.screenshot)) return [];
  return [
    `## Caso ${n}: ${r.action.replace(/\s+/g, " ")}`,
    "",
    // Page text: it must not be able to close the block.
    ...(r.detail ? ["```", ...r.detail.map((l) => l.replace(/```/g, "ˋˋˋ")), "```", ""] : []),
    ...(r.screenshot ? [`![caso ${n}](${r.screenshot})`, ""] : []),
  ];
}

/** The markdown report of a suite run. */
export function suiteReport(suite: QaSuite, results: QaResult[], at: Date): string {
  const passed = results.filter((r) => r.passed).length;
  return [
    `# Suite «${suite.name}»`,
    "",
    `${at.toISOString()} · ${passed} superati su ${suite.cases.length}${results.length < suite.cases.length ? ` (interrotta dopo ${results.length})` : ""}`,
    "",
    ...(suite.url ? [`Pagina di partenza: ${redactPersonal(suite.url)}`, ""] : []),
    "«controlli»: i controlli scritti nel caso, eseguiti dal sistema. «verifica»: controllato sulla pagina con browser_assert. «giudizio»: è la valutazione di Copilot, controllala prima di fidarti.",
    "",
    "| # | Azione | Atteso | Esito | Come | Motivo |",
    "|---|---|---|---|---|---|",
    ...results.map((r, i) => `| ${i + 1} | ${cell(r.action)} | ${cell(r.expected)} | ${r.passed ? "PASS" : "FAIL"} | ${r.by} | ${cell(r.reason)} |`),
    "",
    ...results.flatMap((r, i) => failure(r, i + 1)),
  ].join("\n");
}

/** Escapes text for XML, dropping the characters XML cannot hold at all. */
const xml = (s: string) =>
  s
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** The same run as a JUnit file, which CI servers know how to show. Cases that never ran are skipped ones. */
export function junitReport(suite: QaSuite, results: QaResult[]): string {
  const name = xml(suite.name);
  const failures = results.filter((r) => !r.passed).length;
  const cases = suite.cases.map((c, i) => {
    const r = results[i];
    const open = `  <testcase classname="${name}" name="${i + 1}. ${xml(c.action)}"`;
    if (!r) return `${open}><skipped/></testcase>`;
    if (r.passed) return `${open}/>`;
    return `${open}><failure message="${xml(r.reason)}">${xml((r.detail ?? []).join("\n"))}</failure></testcase>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="${name}" tests="${suite.cases.length}" failures="${failures}" skipped="${suite.cases.length - results.length}">`,
    ...cases,
    "</testsuite>",
    "",
  ].join("\n");
}
