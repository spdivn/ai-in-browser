/** A QA suite run from a terminal: one `copilot -p` per case, in the same session, with the browser tools only. */
import { MCP_SERVER_NAME } from "../../shared/constants";
import { TOOLS } from "../../shared/tools";
import { casePrompt, caseResult, type QaResult, type QaSuite } from "../../extension/src/sidepanel/qa-suite";

export const USAGE = "Uso: run-suite <file esportato.json> [nome suite…] [--out cartella] [--model nome]";

export interface RunOptions {
  file: string;
  names: string[];
  out: string;
  model?: string;
}

export function parseArgs(argv: string[]): RunOptions {
  const rest = [...argv];
  const positional: string[] = [];
  let out = ".";
  let model: string | undefined;
  while (rest.length) {
    const arg = rest.shift()!;
    if (arg === "--out" && rest.length) out = rest.shift()!;
    else if (arg === "--model" && rest.length) model = rest.shift();
    else if (arg.startsWith("--")) throw new Error(USAGE);
    else positional.push(arg);
  }
  const [file, ...names] = positional;
  if (!file) throw new Error(USAGE);
  return { file, names, out, ...(model ? { model } : {}) };
}

export function selectSuites(all: QaSuite[], names: string[]): QaSuite[] {
  if (!all.length) throw new Error("Nessuna suite nel file: creale nelle impostazioni ed esportale.");
  const missing = names.filter((n) => !all.some((s) => s.name === n));
  if (missing.length) throw new Error(`Suite non trovata: ${missing.join(", ")}. Ci sono: ${all.map((s) => s.name).join(", ")}.`);
  return names.length ? all.filter((s) => names.includes(s.name)) : all;
}

/** Reads `--output-format json`: the last thing Copilot said and how each browser_assert ended. */
export function parseOutput(stdout: string): { answer: string; asserts: boolean[]; finished: boolean } {
  const assertCalls = new Set<string>();
  const asserts: boolean[] = [];
  let answer = "";
  let finished = false;
  for (const line of stdout.split("\n")) {
    let event: any;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const data = event?.data;
    if (event?.type === "result") finished = true;
    else if (event?.type === "assistant.message" && data?.content) answer = String(data.content);
    else if (event?.type === "tool.execution_start" && data?.mcpServerName === MCP_SERVER_NAME && data.mcpToolName === "browser_assert")
      assertCalls.add(data.toolCallId);
    else if (event?.type === "tool.execution_complete" && assertCalls.has(data?.toolCallId)) asserts.push(data.success === true);
  }
  return { answer, asserts, finished };
}

export type Spawned = (args: string[]) => Promise<{ stdout: string; stderr: string; code: number | null }>;

/** No ask_user: nobody is there to answer. The allowlist leaves out files, shell, web and other MCP servers. */
const TOOL_NAMES = TOOLS.map((t) => `${MCP_SERVER_NAME}-${t.name}`);

export async function runSuite(suite: QaSuite, copilot: Spawned, options: { session: string; model?: string }): Promise<QaResult[]> {
  const results: QaResult[] = [];
  for (const [i, c] of suite.cases.entries()) {
    const { stdout, stderr, code } = await copilot([
      "-p",
      casePrompt(c, i + 1, suite.cases.length),
      "--output-format",
      "json",
      `--session-id=${options.session}`,
      ...(options.model ? [`--model=${options.model}`] : []),
      "--no-ask-user",
      "--disable-builtin-mcps",
      "--allow-tool",
      MCP_SERVER_NAME,
      // Variadic: last.
      "--available-tools",
      ...TOOL_NAMES,
    ]);
    const run = parseOutput(stdout);
    // A run that never ended says nothing about the page.
    if (code !== 0 || !run.finished) throw new Error(`Copilot si è fermato (codice ${code}): ${stderr.trim().slice(-500) || "nessun messaggio"}`);
    results.push(caseResult(c, run.answer, run.asserts));
  }
  return results;
}
