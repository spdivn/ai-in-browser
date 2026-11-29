import { describe, expect, it, vi } from "vitest";
import { markUntrusted } from "../extension/src/background/untrusted";
import { caseResult, junitReport, runChecks, screenshotOf, startUrl, suiteReport } from "../extension/src/sidepanel/qa-suite";
import { exportBackup, parseBackup } from "../extension/src/sidepanel/settings-io";
import { NO_INSTRUCTIONS } from "../extension/src/sidepanel/instructions";
import { parseArgs, runSuite } from "../host/src/run-suite-lib";
import type { ToolResult } from "../shared/protocol";

const text = (name: string, t: string): ToolResult => markUntrusted(name, { ok: true, content: [{ type: "text", text: t }] });
const call = vi.fn(async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
  if (name === "browser_assert") return args.text === "c'è" ? { ok: true, content: [] } : { ok: false, error: "no" };
  if (name === "browser_console")
    return text(
      name,
      [
        "[log] tutto bene",
        "[error] Failed to load resource: 404 (https://a.it/favicon.ico)",
        "[error] utente mario@a.it non trovato",
        "[exception] TypeError: x",
      ].join("\n"),
    );
  if (name === "browser_network") return text(name, "#2 GET 500 Fetch https://a.it/api");
  return { ok: true, content: [{ type: "image", mimeType: "image/jpeg", data: "FOTO" }] };
});

describe("what a failed check found", () => {
  it("is collected for the report, without personal data", async () => {
    const results = await runChecks(["text=c'è", "noConsoleErrors", "noFailedRequests", "text=manca", "boh"], call);
    expect(results).toEqual([
      { check: "text=c'è", ok: true },
      { check: "noConsoleErrors", ok: false, detail: ["[error] utente [email] non trovato", "[exception] TypeError: x"] },
      { check: "noFailedRequests", ok: false, detail: ["#2 GET 500 Fetch https://a.it/api"] },
      { check: "text=manca", ok: false },
      { check: "boh", ok: false },
    ]);
  });

  it("goes in the report with the picture of the page", () => {
    const c = { action: "a", expected: "b", checks: ["noConsoleErrors"] };
    const failed = {
      ...caseResult(c, "ESITO: PASS", [], [{ check: "noConsoleErrors", ok: false, detail: ["[error] ``` rotto"] }]),
      screenshot: "data:image/jpeg;base64,FOTO",
    };
    const passed = caseResult(c, "ESITO: PASS", [], [{ check: "noConsoleErrors", ok: true }]);
    const report = suiteReport({ name: "s", url: "https://a.it/", cases: [c, c] }, [passed, failed], new Date(0));
    expect(report).toContain("Pagina di partenza: https://a.it/");
    expect(report).toContain("## Caso 2: a");
    expect(report).toContain("noConsoleErrors\n[error] ˋˋˋ rotto");
    expect(report).toContain("![caso 2](data:image/jpeg;base64,FOTO)");
    expect(report).not.toContain("## Caso 1");
  });

  it("reads a screenshot out of the tool result", () => {
    expect(screenshotOf({ ok: true, content: [{ type: "image", mimeType: "image/png", data: "X" }] })).toBe("data:image/png;base64,X");
    expect(screenshotOf({ ok: false, error: "no" })).toBeUndefined();
  });
});

describe("JUnit report", () => {
  it("lists every case, the failed and the never run ones, as valid XML", () => {
    const suite = {
      name: 'carrello <"1">',
      cases: [
        { action: "a & b", expected: "x" },
        { action: "c", expected: "y" },
        { action: "d", expected: "z" },
      ],
    };
    const xml = junitReport(suite, [
      { ...suite.cases[0]!, passed: true, reason: "", by: "giudizio" },
      { ...suite.cases[1]!, passed: false, reason: "rotto <\u0007>", by: "controlli", detail: ["noConsoleErrors", "[error] &"] },
    ]);
    expect(xml).toContain('<testsuite name="carrello &lt;&quot;1&quot;&gt;" tests="3" failures="1" skipped="1">');
    expect(xml).toContain('<testcase classname="carrello &lt;&quot;1&quot;&gt;" name="1. a &amp; b"/>');
    expect(xml).toContain('<failure message="rotto &lt;&gt;">noConsoleErrors\n[error] &amp;</failure>');
    expect(xml).toContain('name="3. d"><skipped/>');
  });
});

describe("starting page of a suite", () => {
  it("is a web address", () => {
    expect(startUrl(" https://a.it/x ")).toBe("https://a.it/x");
    for (const bad of ["a.it", "file:///etc/passwd", "javascript:alert(1)", ""]) expect(startUrl(bad), bad).toBeUndefined();
  });

  it("travels with the settings export, and a bad one is dropped", () => {
    const cases = [{ action: "a", expected: "b" }];
    const backup = { savedPrompts: [], instructions: NO_INSTRUCTIONS, allowlist: [], blocklist: [], profiles: [] };
    const qaSuites = [
      { name: "s", url: "https://a.it/", cases },
      { name: "t", url: "chrome://x", cases },
    ];
    expect(parseBackup(exportBackup({ ...backup, qaSuites }))!.qaSuites).toEqual([qaSuites[0], { name: "t", cases }]);
  });

  const output = {
    stdout: `${JSON.stringify({ type: "assistant.message", data: { content: "ESITO: FAIL - no" } })}\n{"type":"result"}`,
    stderr: "",
    code: 0,
  };

  it("is opened by the terminal runner before the first case, which pictures failures", async () => {
    const order: string[] = [];
    const verify = async (name: string, args: Record<string, unknown>) => (order.push(name), call(name, args));
    const suite = { name: "s", url: "https://a.it/", cases: [{ action: "a", expected: "b" }] };
    const copilot = async () => (order.push("copilot"), output);
    const [result] = await runSuite(suite, copilot, { session: "ID", verify });
    expect(order).toEqual(["browser_navigate", "copilot", "browser_screenshot"]);
    expect(result!.screenshot).toBe("data:image/jpeg;base64,FOTO");
    order.length = 0;
    await runSuite(suite, copilot, { session: "ID", verify, screenshot: false });
    expect(order).not.toContain("browser_screenshot");
    expect(parseArgs(["f.json", "--no-screenshot"]).screenshot).toBe(false);
  });

  it("stops the run when it cannot be reached", async () => {
    const copilot = vi.fn(async () => output);
    const verify = async () => ({ ok: false as const, error: "Negato dall'utente" });
    await expect(runSuite({ name: "s", url: "https://a.it/", cases: [{ action: "a", expected: "b" }] }, copilot, { session: "ID", verify })).rejects.toThrow(
      "Negato dall'utente",
    );
    expect(copilot).not.toHaveBeenCalled();
  });
});
