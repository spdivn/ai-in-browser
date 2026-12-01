import { describe, expect, it } from "vitest";
import { NO_INSTRUCTIONS } from "../extension/src/sidepanel/instructions";
import { exportBackup, mergeBackup, parseBackup, type Backup } from "../extension/src/sidepanel/settings-io";

const suite = { name: "carrello", cases: [{ action: "apri", expected: "si apre" }] };
const profile = { name: "shop", folder: "/p", agent: "qa", contextTier: "long_context", browserOnly: true, allowlist: ["a.it"] };
const empty: Backup = { savedPrompts: [], instructions: NO_INSTRUCTIONS, allowlist: [], blocklist: [], qaSuites: [], profiles: [] };

describe("settings backup", () => {
  it("carries QA suites and project profiles through export and import", () => {
    const read = parseBackup(exportBackup({ ...empty, qaSuites: [suite], profiles: [profile] }))!;
    expect(read.qaSuites).toEqual([suite]);
    expect(read.profiles).toEqual([profile]);
  });

  it("keeps only well formed suites and profiles", () => {
    const read = parseBackup(
      JSON.stringify({
        app: "copilot-in-browser",
        qaSuites: [{ name: "", cases: suite.cases }, { name: "vuota", cases: [{ action: "x" }] }, 3, suite],
        profiles: [{ name: "p", contextTier: "enorme", browserOnly: "si", allowlist: ["non valido", "ok.it"] }, {}],
      }),
    )!;
    expect(read.qaSuites).toEqual([suite]);
    expect(read.profiles).toEqual([{ name: "p", folder: "", agent: "", contextTier: "", browserOnly: false, allowlist: ["ok.it"] }]);
  });

  it("reads an older file without suites or profiles", () => {
    const read = parseBackup(JSON.stringify({ app: "copilot-in-browser" }))!;
    expect([read.qaSuites, read.profiles]).toEqual([[], []]);
    const old = parseBackup(JSON.stringify({ app: "copilot-in-browser", profiles: [{ name: "p", cwd: "/progetto" }] }))!;
    expect(old.profiles[0]!.folder).toBe("/progetto");
  });

  it("merges by name, the imported one winning", () => {
    const current = {
      savedPrompts: [],
      instructions: NO_INSTRUCTIONS,
      perm: { mode: "ask" as const, allowlist: [] },
      qaSuites: [
        { name: "altra", cases: suite.cases },
        { ...suite, cases: [] },
      ],
      profiles: [{ ...profile, folder: "/vecchio" }],
    };
    const merged = mergeBackup(current, { ...empty, qaSuites: [suite], profiles: [profile] });
    expect(merged.qaSuites.map((s) => [s.name, s.cases.length])).toEqual([
      ["altra", 1],
      ["carrello", 1],
    ]);
    expect(merged.profiles).toEqual([profile]);
  });
});
