import { describe, expect, it } from "vitest";
import { parseArgs, parseOutput, runSuite, selectSuites } from "../host/src/run-suite-lib";

const line = (type: string, data: unknown) => JSON.stringify({ type, data });
const output = (answer: string, assertOk?: boolean) =>
  [
    "non json",
    ...(assertOk === undefined
      ? []
      : [
          line("tool.execution_start", { toolCallId: "t1", mcpServerName: "copilot-in-browser", mcpToolName: "browser_assert" }),
          line("tool.execution_complete", { toolCallId: "t1", success: assertOk }),
        ]),
    line("assistant.message", { content: answer }),
    line("assistant.message", { content: "" }),
    JSON.stringify({ type: "result", exitCode: 0 }),
  ].join("\n");

const suite = {
  name: "s",
  cases: [
    { action: "a", expected: "b" },
    { action: "c", expected: "d" },
  ],
};

describe("suite runner", () => {
  it("reads the last answer and the outcome of each assertion", () => {
    expect(parseOutput(output("ESITO: PASS", false))).toEqual({ answer: "ESITO: PASS", asserts: [false], finished: true });
    expect(parseOutput("")).toEqual({ answer: "", asserts: [], finished: false });
  });

  it("does not take another server's tool for an assertion", () => {
    const other = [
      line("tool.execution_start", { toolCallId: "x", mcpServerName: "altro", mcpToolName: "browser_assert" }),
      line("tool.execution_complete", { toolCallId: "x", success: false }),
    ].join("\n");
    expect(parseOutput(other).asserts).toEqual([]);
  });

  it("runs every case in one session, with browser tools only", async () => {
    const calls: string[][] = [];
    const answers = [output("ESITO: PASS", false), output("ESITO: PASS")];
    const results = await runSuite(suite, async (args) => (calls.push(args), { stdout: answers.shift()!, code: 0, stderr: "" }), { session: "ID" });
    expect(results.map((r) => [r.passed, r.by])).toEqual([
      [false, "verifica"],
      [true, "giudizio"],
    ]);
    for (const args of calls) {
      expect(args).toContain("--session-id=ID");
      expect(args).toContain("--disable-builtin-mcps");
      expect(args).toContain("copilot-in-browser-browser_assert");
      expect(args).not.toContain("ask_user");
      expect(args).not.toContain("--allow-all");
    }
  });

  it("stops, instead of judging, when Copilot itself fails", async () => {
    await expect(runSuite(suite, async () => ({ stdout: "", code: 1, stderr: "not logged in" }), { session: "ID" })).rejects.toThrow("not logged in");
  });

  it("reads its arguments and picks the suites", () => {
    expect(parseArgs(["f.json", "s", "--out", "o", "--model", "m"])).toEqual({ file: "f.json", names: ["s"], out: "o", model: "m" });
    expect(() => parseArgs([])).toThrow(/Uso/);
    expect(() => parseArgs(["f", "--boh"])).toThrow(/Uso/);
    expect(selectSuites([suite], [])).toEqual([suite]);
    expect(() => selectSuites([suite], ["x"])).toThrow(/x/);
    expect(() => selectSuites([], [])).toThrow(/Nessuna suite/);
  });
});
