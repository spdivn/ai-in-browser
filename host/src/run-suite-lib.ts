/** A QA suite run from a terminal: one `copilot -p` per case, in the same session, with the browser tools only. */
import { MCP_SERVER_NAME } from "../../shared/constants";
import { TOOLS } from "../../shared/tools";
import type { ToolResult } from "../../shared/protocol";
import { t } from "../../extension/src/i18n";
import { casePrompt, caseResult, needsRecording, runChecks, screenshotOf, type QaResult, type QaSuite } from "../../extension/src/sidepanel/qa-suite";

/** The command line help, in the current language. */
export const usage = (): string => t("qa.cli.usage");

export interface RunOptions {
  file: string;
  names: string[];
  out: string;
  model?: string;
  /** Only when false: pictures of failed cases are left out of the report. */
  screenshot?: false;
}

/** Reads the command line of the suite runner; throws the usage text when it makes no sense. */
export function parseArgs(argv: string[]): RunOptions {
  const rest = [...argv];
  const positional: string[] = [];
  let out = ".";
  let model: string | undefined;
  let screenshot = true;
  while (rest.length) {
    const arg = rest.shift()!;
    if (arg === "--out" && rest.length) out = rest.shift()!;
    else if (arg === "--model" && rest.length) model = rest.shift();
    else if (arg === "--no-screenshot") screenshot = false;
    else if (arg.startsWith("--")) throw new Error(usage());
    else positional.push(arg);
  }
  const [file, ...names] = positional;
  if (!file) throw new Error(usage());
  return { file, names, out, ...(model ? { model } : {}), ...(screenshot ? {} : { screenshot: false as const }) };
}

/** The suites to run: those named, or all of them; throws when a name is unknown. */
export function selectSuites(all: QaSuite[], names: string[]): QaSuite[] {
  if (!all.length) throw new Error(t("qa.cli.noSuites"));
  const missing = names.filter((n) => !all.some((s) => s.name === n));
  if (missing.length) throw new Error(t("qa.cli.unknownSuite", { missing: missing.join(", "), names: all.map((s) => s.name).join(", ") }));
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

/** Runs copilot with fixed arguments; the prompt goes on stdin, so suite text never reaches a command line. */
export type Spawned = (args: string[], prompt: string) => Promise<{ stdout: string; stderr: string; code: number | null }>;

/** No ask_user: nobody is there to answer. The allowlist leaves out files, shell, web and other MCP servers. */
const TOOL_NAMES = TOOLS.map((t) => `${MCP_SERVER_NAME}-${t.name}`);

export type Verify = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

/** Runs the cases in order, then each case's own checks directly through the extension. */
export async function runSuite(
  suite: QaSuite,
  copilot: Spawned,
  options: { session: string; model?: string; verify?: Verify; screenshot?: boolean },
): Promise<QaResult[]> {
  const results: QaResult[] = [];
  if (suite.url) {
    const opened = await options.verify?.("browser_navigate", { url: suite.url });
    // Running the cases somewhere else would only produce failures that mean nothing.
    if (!opened?.ok) throw new Error(t("qa.cli.startFailed", { error: opened ? opened.error : t("qa.cli.noBrowser") }));
  }
  for (const [i, c] of suite.cases.entries()) {
    // Starts the recording, so that what the case does is seen by its checks.
    if (needsRecording(c)) await options.verify?.("browser_console", {});
    const args = [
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
    ];
    const { stdout, stderr, code } = await copilot(args, casePrompt(c, i + 1, suite.cases.length));
    const run = parseOutput(stdout);
    // A run that never ended says nothing about the page.
    if (code !== 0 || !run.finished)
      throw new Error(t("qa.cli.copilotStopped", { code: String(code), message: stderr.trim().slice(-500) || t("qa.cli.noMessage") }));
    const call = options.verify ?? (async () => ({ ok: false as const, error: t("qa.cli.noBrowser") }));
    const result = caseResult(c, run.answer, run.asserts, await runChecks(c.checks ?? [], call));
    const picture = result.passed || options.screenshot === false ? undefined : screenshotOf(await options.verify?.("browser_screenshot", {}));
    results.push(picture ? { ...result, screenshot: picture } : result);
  }
  return results;
}
