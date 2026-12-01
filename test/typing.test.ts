// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasFocus, typeRef } from "../extension/src/background/page-scripts";
import { fakeChrome } from "./chrome-debugger.fake";
import { pageTexts } from "../extension/src/background/page-texts";

const tx = pageTexts();

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

type RefWindow = { __cibRefs?: Map<string, Element> };

function field(html: string): HTMLInputElement {
  document.body.innerHTML = html;
  const el = document.body.firstElementChild as HTMLInputElement;
  el.setAttribute("data-cib-ref", "e1");
  (window as unknown as RefWindow).__cibRefs = new Map([["e1", el]]);
  return el;
}

afterEach(() => vi.unstubAllGlobals());

describe("animated typing in fields", () => {
  it("fills character by character and fires change once", async () => {
    const el = field("<input>");
    const seen: string[] = [];
    let changes = 0;
    el.addEventListener("input", () => seen.push(el.value));
    el.addEventListener("change", () => changes++);
    expect(await typeRef(tx, "e1", "ciao", true)).toMatchObject({ ok: true });
    expect(seen).toEqual(["c", "ci", "cia", "ciao"]);
    expect(changes).toBe(1);
  });

  it("types long texts in chunks, and numbers at once", async () => {
    const area = field("<textarea></textarea>");
    let inputs = 0;
    area.addEventListener("input", () => inputs++);
    await typeRef(tx, "e1", "x".repeat(700), true);
    expect(area.value).toHaveLength(700);
    expect(inputs).toBe(70);

    const number = field('<input type="number">');
    let events = 0;
    number.addEventListener("input", () => events++);
    await typeRef(tx, "e1", "12.5", true);
    expect(events).toBe(1);
  });

  it("knows where the keyboard goes", () => {
    const el = field("<div tabindex='0'></div>");
    expect(hasFocus("e1")).toBe(false);
    el.focus();
    expect(hasFocus("e1")).toBe(true);
  });
});

describe("trusted typing in editors", () => {
  let page: Record<string, unknown>;
  let inserted: string[];
  let exec: typeof import("../extension/src/background/tool-executor").executeTool;

  beforeEach(async () => {
    vi.resetModules();
    inserted = [];
    const fake = fakeChrome();
    fake.chrome.debugger.sendCommand.mockImplementation(async (_t: unknown, method: string, params?: any) => {
      if (method === "Input.insertText") inserted.push(params.text);
      return {};
    });
    page = { canAnimate: true, selectEditable: { ok: true }, hasFocus: true };
    fake.chrome.scripting.executeScript.mockImplementation(async ({ func }: any) => {
      const r = page[func.name];
      return [{ result: typeof r === "function" ? r() : r }];
    });
    page.editableText = () => ({ ok: true, text: inserted.join("") });
    page.typeRef = { ok: true, text: "fallback" };
    vi.stubGlobal("chrome", fake.chrome);
    exec = (await import("../extension/src/background/tool-executor")).executeTool;
  });

  it("sends one keystroke at a time when watched, all at once otherwise", async () => {
    await exec("browser_type", { ref: "e1", text: "ciao 🙂" }, 1);
    expect(inserted).toEqual(["c", "i", "a", "o", " ", "🙂"]);
    inserted.length = 0;
    page.canAnimate = false;
    await exec("browser_type", { ref: "e1", text: "ciao" }, 1);
    expect(inserted).toEqual(["ciao"]);
  });

  it("stops if the focus moves, instead of typing elsewhere", async () => {
    page.hasFocus = false;
    await exec("browser_type", { ref: "e1", text: "segreto" }, 1);
    expect(inserted).toEqual(["s"]);
  });
});
