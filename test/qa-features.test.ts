import { describe, expect, it } from "vitest";
import { bugReport } from "../extension/src/background/bug-report";
import { markDifferences } from "../extension/src/background/visual";
import { profileValues, saveProfile, type Profile } from "../extension/src/sidepanel/profiles";
import { setLang } from "../extension/src/i18n";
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
    expect(verdictOf("RESULT: FAIL - no text")).toEqual({ passed: false, reason: "no text" });
    expect(casePrompt({ action: "a", expected: "b" }, 1, 2)).toContain("Test case 1 of 2.");
    expect(casePrompt({ action: "{n}", expected: "b" }, 1, 2)).toContain("Action: {n}\n");
    setLang("it");
    expect(casePrompt({ action: "a", expected: "b" }, 1, 2)).toContain("Caso di test 1 di 2.");
    setLang("en");
  });

  it("reports the cases run, saying when it was interrupted", () => {
    const suite = { name: "s", cases: parseCases("a|b => c\nd => e") };
    const report = suiteReport(suite, [{ ...suite.cases[0]!, passed: true, reason: "ok", by: "judgement" }], new Date(0));
    expect(report).toContain("1 of 2 passed (stopped after 1)");
    expect(report).toContain("| 1 | a\\|b | c | PASS | judgement | ok |");
    setLang("it");
    expect(suiteReport(suite, [{ ...suite.cases[0]!, passed: true, reason: "ok", by: "judgement" }], new Date(0))).toContain("| PASS | giudizio | ok |");
    setLang("en");
  });
});

describe("project profiles", () => {
  const profile: Profile = { name: "b", folder: "/p", agent: "qa", contextTier: "", browserOnly: true, allowlist: ["a.it", "bank.it"] };

  it("never allow an excluded site", () => {
    expect(profileValues(profile, { mode: "auto", allowlist: [], blocklist: ["bank.it"] }).perm).toEqual({
      mode: "auto",
      allowlist: ["a.it"],
      blocklist: ["bank.it"],
    });
  });

  it("are replaced by name and kept sorted", () => {
    expect(saveProfile([profile, { ...profile, name: "a" }], { ...profile, folder: "/q" }).map((p) => [p.name, p.folder])).toEqual([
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
    expect(report).toContain("No requests recorded");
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
