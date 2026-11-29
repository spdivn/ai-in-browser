import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseResult, suiteReport } from "../extension/src/sidepanel/qa-suite";
import { fakeChrome } from "./chrome-debugger.fake";

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

describe("browser_assert", () => {
  let fake: ReturnType<typeof fakeChrome>;
  let exec: typeof import("../extension/src/background/tool-executor").executeTool;
  const run = (args: Record<string, unknown>) => exec("browser_assert", { timeout: 0, ...args }, 1);
  const pageHas = (met: boolean) => fake.chrome.scripting.executeScript.mockResolvedValue([{ result: { met } }]);

  beforeEach(async () => {
    vi.resetModules();
    fake = fakeChrome();
    vi.stubGlobal("chrome", fake.chrome);
    exec = (await import("../extension/src/background/tool-executor")).executeTool;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("passes when every condition holds, listing them", async () => {
    pageHas(true);
    const result = await run({ text: "Ordine inviato", url: "a.it" });
    expect(result).toEqual({
      ok: true,
      content: [{ type: "text", text: 'VERIFICA SUPERATA\n✔ testo "Ordine inviato" presente\n✔ l\'URL contiene "a.it"' }],
    });
  });

  it("fails naming each condition that does not hold, without quoting the page", async () => {
    pageHas(false);
    const result = await run({ selector: ".ok", url: "/grazie" });
    expect(result).toEqual({ ok: false, error: 'VERIFICA FALLITA\n✖ selettore .ok presente\n✖ l\'URL contiene "/grazie"' });
  });

  it("checks that something is gone", async () => {
    pageHas(true);
    const result = await run({ text: "Caricamento", state: "gone" });
    expect(result).toMatchObject({ ok: true });
    expect(fake.chrome.scripting.executeScript.mock.calls[0]![0].args).toEqual(["Caricamento", null, "gone"]);
  });

  it("counts the errors in the console", async () => {
    await run({ noConsoleErrors: "true" });
    fake.emit(1, "Runtime.exceptionThrown", { exceptionDetails: { text: "boom" } });
    fake.emit(1, "Runtime.consoleAPICalled", { type: "warning", args: [{ value: "attenzione" }] });
    const result = await run({ noConsoleErrors: "true" });
    expect(result).toEqual({ ok: false, error: "VERIFICA FALLITA\n✖ nessun errore in console (1: leggili con browser_console)" });
  });

  it("ignores the icon the browser asks for by itself", async () => {
    await run({ noConsoleErrors: "true" });
    const entry = (url: string) => ({ entry: { level: "error", text: "Failed to load resource: 404", url } });
    fake.emit(1, "Log.entryAdded", entry("https://a.it/favicon.ico"));
    await expect(run({ noConsoleErrors: "true" })).resolves.toMatchObject({ ok: true });
    fake.emit(1, "Log.entryAdded", entry("https://a.it/app.js"));
    await expect(run({ noConsoleErrors: "true" })).resolves.toMatchObject({ ok: false });
  });

  it("does not certify the network before it was being recorded", async () => {
    const first = await run({ noFailedRequests: "true" });
    expect(first).toMatchObject({ ok: false, error: expect.stringContaining("ricarica la pagina") });
    await expect(run({ noFailedRequests: "true" })).resolves.toMatchObject({ ok: true });
  });

  it("needs at least one condition", async () => {
    await expect(run({})).resolves.toMatchObject({ ok: false, error: expect.stringContaining("almeno una condizione") });
  });
});

describe("a suite case with assertions", () => {
  const c = { action: "a", expected: "b" };

  it("fails when an assertion failed, whatever the answer says", () => {
    expect(caseResult(c, "ESITO: PASS", [true, false])).toEqual({ ...c, passed: false, reason: "Verifica fallita sulla pagina.", by: "verifica" });
  });

  it("says whether the pass was checked or is only a judgment", () => {
    expect(caseResult(c, "ESITO: PASS", [true]).by).toBe("verifica");
    expect(caseResult(c, "ESITO: PASS", []).by).toBe("giudizio");
    const report = suiteReport({ name: "s", cases: [c, c] }, [caseResult(c, "ESITO: PASS", [true]), caseResult(c, "ESITO: PASS", [])], new Date(0));
    expect(report).toContain("| 1 | a | b | PASS | verifica |  |");
    expect(report).toContain("| 2 | a | b | PASS | giudizio |  |");
  });
});
