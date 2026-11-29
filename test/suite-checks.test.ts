import { describe, expect, it, vi } from "vitest";
import { casesText, caseResult, checkArgs, needsRecording, parseCases, suiteReport } from "../extension/src/sidepanel/qa-suite";
import { exportBackup, parseBackup } from "../extension/src/sidepanel/settings-io";
import { NO_INSTRUCTIONS } from "../extension/src/sidepanel/instructions";
import { runSuite } from "../host/src/run-suite-lib";

const line = "apri => si apre ?? text=Ordine inviato ?? url=/grazie ?? noConsoleErrors";
const [c] = parseCases(line);

describe("checks written in a QA case", () => {
  it("are read from the line and written back", () => {
    expect(c).toEqual({ action: "apri", expected: "si apre", checks: ["text=Ordine inviato", "url=/grazie", "noConsoleErrors"] });
    expect(casesText([c!])).toBe(line);
  });

  it("turn into browser_assert arguments", () => {
    expect(checkArgs("gone= Caricamento ")).toEqual({ text: "Caricamento", state: "gone" });
    expect(checkArgs("selector=a[href='x=y']")).toEqual({ selector: "a[href='x=y']" });
    expect(checkArgs("noFailedRequests")).toEqual({ noFailedRequests: "true" });
    expect(checkArgs("titolo=x")).toBeUndefined();
    expect(needsRecording(c!)).toBe(true);
    expect(needsRecording({ action: "a", expected: "b", checks: ["text=x"] })).toBe(false);
  });

  it("decide the outcome: a failed one beats the model's PASS", () => {
    expect(caseResult(c!, "ESITO: PASS", [], [{ check: "url=/grazie", ok: false }])).toMatchObject({
      passed: false,
      by: "controlli",
      reason: "Controllo fallito: url=/grazie",
    });
    expect(caseResult(c!, "ESITO: PASS", [], [{ check: "noConsoleErrors", ok: true }])).toMatchObject({ passed: false, by: "controlli" });
    const all = c!.checks!.map((check) => ({ check, ok: true }));
    expect(caseResult(c!, "ESITO: PASS", [], all)).toMatchObject({ passed: true, by: "controlli" });
    expect(suiteReport({ name: "s", cases: [c!] }, [caseResult(c!, "ESITO: PASS", [], all)], new Date(0))).toContain("| PASS | controlli |");
  });

  it("survive export and import", () => {
    const backup = { savedPrompts: [], instructions: NO_INSTRUCTIONS, allowlist: [], blocklist: [], profiles: [], qaSuites: [{ name: "s", cases: [c!] }] };
    expect(parseBackup(exportBackup(backup))!.qaSuites).toEqual([{ name: "s", cases: [c!] }]);
  });

  it("are run by the terminal runner itself, recording before the case when needed", async () => {
    const order: string[] = [];
    const verify = vi.fn(async (name: string, args: Record<string, unknown>) => {
      order.push(`${name} ${Object.keys(args)[0] ?? ""}`.trim());
      return args.url ? { ok: false as const, error: "no" } : { ok: true as const, content: [] };
    });
    const copilot = async (_args: string[], prompt: string) => {
      order.push("copilot");
      expect(prompt).toContain("Azione: apri");
      return {
        stdout: `${JSON.stringify({ type: "assistant.message", data: { content: "ESITO: PASS" } })}\n{"type":"result"}`,
        stderr: "",
        code: 0,
      };
    };
    const [result] = await runSuite({ name: "s", cases: [c!] }, copilot, { session: "ID", verify });
    expect(order).toEqual(["browser_console", "copilot", "browser_assert text", "browser_assert url", "browser_assert noConsoleErrors", "browser_screenshot"]);
    expect(result).toMatchObject({ passed: false, reason: "Controllo fallito: url=/grazie" });
  });
});
