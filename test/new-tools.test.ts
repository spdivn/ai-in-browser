import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeChrome } from "./chrome-debugger.fake";

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

let fake: ReturnType<typeof fakeChrome>;
let exec: typeof import("../extension/src/background/tool-executor").executeTool;
/** Page script results by function name; a function receives the script args. */
let page: Record<string, unknown>;

const textOf = (r: Awaited<ReturnType<typeof exec>>) => (r.ok && r.content[0].type === "text" ? r.content[0].text : r);

beforeEach(async () => {
  vi.resetModules();
  page = {};
  fake = fakeChrome();
  fake.chrome.scripting.executeScript.mockImplementation(async ({ func, args }: any) => {
    const r = page[func.name];
    return [{ result: typeof r === "function" ? r(...args) : r }];
  });
  Object.assign(fake.chrome.tabs, { onUpdated: { addListener: vi.fn(), removeListener: vi.fn() } });
  vi.stubGlobal("chrome", fake.chrome);
  exec = (await import("../extension/src/background/tool-executor")).executeTool;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("browser_hover", () => {
  it("moves the trusted mouse pointer to the centre of the ref", async () => {
    page.refPoint = { ok: true, x: 10, y: 20 };
    expect(textOf(await exec("browser_hover", { ref: "e1" }, 1))).toBe("Mouse su e1.");
    const moves = fake.chrome.debugger.sendCommand.mock.calls.filter((c) => c[1] === "Input.dispatchMouseEvent").map((c) => c[2]);
    expect(moves).toEqual([{ type: "mouseMoved", x: 10, y: 20 }]);
  });

  it("reports stale refs without touching the debugger", async () => {
    page.refPoint = { ok: false, error: "Ref non valido o scaduto (e9)" };
    expect(await exec("browser_hover", { ref: "e9" }, 1)).toEqual({ ok: false, error: "Ref non valido o scaduto (e9)" });
    expect(fake.chrome.debugger.attach).not.toHaveBeenCalled();
  });
});

describe("browser_fill_form", () => {
  beforeEach(() => {
    page.selectEditable = { ok: false, error: "not editable" };
  });

  it("fills every field in order", async () => {
    const typed: string[] = [];
    page.typeRef = (ref: string, value: string) => (typed.push(`${ref}=${value}`), { ok: true, text: "ok" });
    const r = await exec(
      "browser_fill_form",
      {
        fields: [
          { ref: "e1", value: "Ivan" },
          { ref: "e2", value: "ciao" },
        ],
      },
      1,
    );
    expect(textOf(r)).toBe("Compilati 2 campi: e1, e2.");
    expect(typed).toEqual(["e1=Ivan", "e2=ciao"]);
  });

  it("stops at the first failure and says what was already filled", async () => {
    page.typeRef = (ref: string) => (ref === "e2" ? { ok: false, error: "Campo disabilitato." } : { ok: true, text: "ok" });
    const fields = ["e1", "e2", "e3"].map((ref) => ({ ref, value: "x" }));
    expect(await exec("browser_fill_form", { fields }, 1)).toEqual({ ok: false, error: "Campo disabilitato. Campi già compilati: e1." });
  });

  it("rejects empty and oversized forms", async () => {
    expect(await exec("browser_fill_form", { fields: [] }, 1)).toMatchObject({ ok: false });
    const many = Array.from({ length: 21 }, (_, i) => ({ ref: `e${i}`, value: "x" }));
    expect(await exec("browser_fill_form", { fields: many }, 1)).toMatchObject({ ok: false, error: expect.stringContaining("massimo 20") });
  });
});

describe("browser_wait_for", () => {
  it("polls until the condition holds", async () => {
    let n = 0;
    page.waitCheck = () => ({ met: ++n === 3 });
    expect(textOf(await exec("browser_wait_for", { text: "Fatto" }, 1))).toBe('Trovato: testo "Fatto".');
    expect(n).toBe(3);
  });

  it("times out, and reports invalid selectors at once", async () => {
    page.waitCheck = () => ({ met: false });
    expect(await exec("browser_wait_for", { selector: ".x", state: "gone", timeout: 0.3 }, 1)).toEqual({
      ok: false,
      error: "Timeout: selettore .x ancora presente dopo 0.3 s.",
    });
    page.waitCheck = () => ({ met: false, error: "Selettore CSS non valido: [" });
    expect(await exec("browser_wait_for", { selector: "[" }, 1)).toEqual({ ok: false, error: "Selettore CSS non valido: [" });
    expect(await exec("browser_wait_for", {}, 1)).toMatchObject({ ok: false });
  });
});

describe("robustness", () => {
  it("tells the model when a click loaded another page", async () => {
    page.clickRef = { ok: true, text: "Click eseguito su e1." };
    fake.chrome.tabs.get
      .mockResolvedValueOnce({ id: 1, url: "https://a.it/", status: "complete" } as any)
      .mockResolvedValue({ id: 1, url: "https://a.it/grazie", title: "Grazie", status: "complete" } as any);
    expect(textOf(await exec("browser_click", { ref: "e1" }, 1))).toBe(
      "Click eseguito su e1.\nLa pagina è cambiata: Grazie (https://a.it/grazie). I ref precedenti non valgono più.",
    );
  });

  it("does not wait forever for a page blocked by a dialog", async () => {
    vi.useFakeTimers();
    fake.chrome.scripting.executeScript.mockImplementation(() => new Promise(() => {}));
    const r = exec("browser_read_page", {}, 1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await r).toEqual({ ok: false, error: "La pagina non risponde (forse una finestra di dialogo aperta)." });
  });
});
