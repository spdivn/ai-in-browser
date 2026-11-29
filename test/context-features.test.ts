// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { expandSlash, fillVariables, needsPage } from "../extension/src/sidepanel/saved-prompts";
import { mentionAt } from "../extension/src/sidepanel/composer";
import { tabEntries } from "../extension/src/sidepanel/command-menu";
import { NO_INSTRUCTIONS, dueInstructions, saveSiteInstruction } from "../extension/src/sidepanel/instructions";
import { exportBackup, mergeBackup, parseBackup } from "../extension/src/sidepanel/settings-io";
import { instructionsBlock, stripPage } from "../extension/src/sidepanel/updates";
import { pickElement } from "../extension/src/background/picker-page";

describe("prompt variables", () => {
  it("fills the known ones and leaves other braces alone", () => {
    const text = expandSlash("/x", [{ name: "x", text: "{{title}} ({{url}}) {{date}} {{altro}}" }]);
    expect(needsPage(text)).toBe(true);
    expect(needsPage("{{date}}")).toBe(false);
    expect(fillVariables(text, { title: "T", url: "u", date: "oggi" })).toBe("T (u) oggi {{altro}}");
  });
});

describe("tab mentions", () => {
  it("finds the @word at the caret only", () => {
    expect(mentionAt("vedi @jir", 9)).toEqual({ start: 5, query: "jir" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("a@b.it", 6)).toBeUndefined();
    expect(mentionAt("@x poi", 6)).toBeUndefined();
  });

  it("offers matching web tabs", () => {
    const tabs = [
      { id: 1, title: "Jira", url: "https://jira.a.it/" },
      { id: 2, title: "Impostazioni", url: "chrome://settings" },
      { id: 3, title: "Posta", url: "https://mail.a.it/" },
    ];
    expect(tabEntries(tabs, "").map((e) => e.tabId)).toEqual([1, 3]);
    expect(tabEntries(tabs, "JIR")).toEqual([{ kind: "tab", tabId: 1, name: "Jira", detail: "https://jira.a.it/" }]);
  });
});

describe("custom instructions", () => {
  const config = saveSiteInstruction({ ...NO_INSTRUCTIONS, global: "Sii breve" }, "a.it", "Usa il tu");

  it("sends each one once, on its site", () => {
    const sent = new Set<string>();
    const first = dueInstructions(config, "altro.com", sent)!;
    expect(first.text).toBe("Sii breve");
    first.keys.forEach((k) => sent.add(k));
    expect(dueInstructions(config, "altro.com", sent)).toBeUndefined();
    expect(dueInstructions(config, "sub.a.it", sent)!.text).toBe("a.it: Usa il tu");
    expect(dueInstructions(config, "nota.it", sent)).toBeUndefined();
  });

  it("are hidden from replayed prompts", () => {
    expect(stripPage(`domanda${instructionsBlock("Sii breve")}`)).toBe("domanda");
  });
});

describe("settings export and import", () => {
  const backup = {
    savedPrompts: [{ name: "p", text: "testo" }],
    instructions: { global: "g", sites: [{ host: "a.it", text: "t" }] },
    allowlist: ["ok.it", "banca.it"],
    blocklist: ["no.it"],
    lang: "en" as const,
    qaSuites: [],
    profiles: [],
  };

  it("round-trips, and drops what is malformed", () => {
    expect(parseBackup(exportBackup(backup))).toEqual(backup);
    expect(parseBackup("nope")).toBeUndefined();
    expect(parseBackup('{"app":"other"}')).toBeUndefined();
    const dirty = parseBackup(
      JSON.stringify({
        app: "copilot-in-browser",
        mode: "all",
        savedPrompts: [{ name: "bad name", text: "x" }, 3],
        allowlist: ["a b.it", "<x>.it", "good.it", 5],
        theme: { scheme: "dark", preset: "custom", custom: { from: "red", to: "#000000" } },
      }),
    )!;
    expect(dirty).toEqual({ savedPrompts: [], instructions: NO_INSTRUCTIONS, allowlist: ["good.it"], blocklist: [], qaSuites: [], profiles: [] });
  });

  it("never changes the mode nor un-excludes a site", () => {
    const merged = mergeBackup(
      { savedPrompts: [], instructions: NO_INSTRUCTIONS, perm: { mode: "ask", allowlist: [], blocklist: ["banca.it"] }, qaSuites: [], profiles: [] },
      backup,
    );
    expect(merged.perm).toEqual({ mode: "ask", allowlist: ["ok.it"], blocklist: ["banca.it", "no.it"] });
    expect(merged.savedPrompts).toEqual(backup.savedPrompts);
    expect(merged.instructions).toEqual(backup.instructions);
  });
});

describe("element picker", () => {
  afterEach(() => (document.body.innerHTML = ""));

  it("describes the clicked element without typed values, keeping the click from the page", async () => {
    document.body.innerHTML = `<div id="box"><p>uno</p><p>due <input value="segreto"></p></div>`;
    let clicked = false;
    const target = document.querySelectorAll("p")[1]!;
    target.addEventListener("click", () => (clicked = true));
    const picked = pickElement("scegli");
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const element = (await picked)!;
    expect(element.selector).toBe("#box > p:nth-of-type(2)");
    expect(element.html).not.toContain("segreto");
    expect(clicked).toBe(false);
    expect(document.documentElement.querySelectorAll("div[style]")).toHaveLength(0);
  });

  it("gives up on Esc", async () => {
    const picked = pickElement("scegli");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(await picked).toBeNull();
  });
});
