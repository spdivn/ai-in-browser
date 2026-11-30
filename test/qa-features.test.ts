import { describe, expect, it } from "vitest";
import { bugReport } from "../extension/src/background/bug-report";
import { markDifferences } from "../extension/src/background/visual";
import { profileValues, saveProfile, type Profile } from "../extension/src/sidepanel/profiles";
import { casePrompt, parseCases, suiteReport, verdictOf } from "../extension/src/sidepanel/qa-suite";

describe("QA suites", () => {
  it("reads one case per line and ignores lines without an expectation", () => {
    expect(parseCases("apri => si apre\nsenza freccia\n => niente\na => b => c")).toEqual([
      { action: "apri", expected: "si apre" },
      { action: "a", expected: "b => c" },
    ]);
  });

  it("takes the last verdict line, and fails an answer without one", () => {
    expect(verdictOf("Scrivo ESITO: PASS alla fine.\n**ESITO:** boh\nESITO: FAIL - manca il testo")).toEqual({ passed: false, reason: "manca il testo" });
    expect(verdictOf("ESITO: pass")).toEqual({ passed: true, reason: "" });
    expect(verdictOf("tutto bene").passed).toBe(false);
    expect(casePrompt({ action: "a", expected: "b" }, 1, 2)).toContain("Caso di test 1 di 2.");
  });

  it("reports the cases run, saying when it was interrupted", () => {
    const suite = { name: "s", cases: parseCases("a|b => c\nd => e") };
    const report = suiteReport(suite, [{ ...suite.cases[0]!, passed: true, reason: "ok", by: "giudizio" }], new Date(0));
    expect(report).toContain("1 superati su 2 (interrotta dopo 1)");
    expect(report).toContain("| 1 | a\\|b | c | PASS | giudizio | ok |");
  });
});

describe("project profiles", () => {
  const profile: Profile = { name: "b", cwd: "/p", agent: "qa", contextTier: "", browserOnly: true, allowlist: ["a.it", "bank.it"] };

  it("never allow an excluded site", () => {
    expect(profileValues(profile, { mode: "auto", allowlist: [], blocklist: ["bank.it"] }).perm).toEqual({
      mode: "auto",
      allowlist: ["a.it"],
      blocklist: ["bank.it"],
    });
  });

  it("are replaced by name and kept sorted", () => {
    expect(saveProfile([profile, { ...profile, name: "a" }], { ...profile, cwd: "/q" }).map((p) => [p.name, p.cwd])).toEqual([
      ["a", "/p"],
      ["b", "/q"],
    ]);
  });
});

describe("bug report", () => {
  it("collects the environment and keeps log lines inside their block", () => {
    const report = bugReport({ url: "https://a.it", title: "T", at: new Date(0), userAgent: "UA", console: ["``` fuori"], network: [], steps: "" });
    expect(report).toContain("# Bug: T");
    expect(report).toContain("ˋˋˋ fuori");
    expect(report).toContain("Nessuna richiesta registrata");
  });
});

describe("visual comparison", () => {
  it("counts and marks the pixels that changed beyond compression noise", () => {
    const before = new Uint8ClampedArray([10, 10, 10, 255, 10, 10, 10, 255]);
    const after = new Uint8ClampedArray([20, 10, 10, 255, 200, 10, 10, 255]);
    expect(markDifferences(before, after)).toBe(1);
    expect([...after]).toEqual([20, 10, 10, 255, 255, 0, 64, 255]);
  });
});
