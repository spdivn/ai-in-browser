// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { targetsOf, unmarkTargets } from "../extension/src/background/targets-page";
import { lookUpTargets } from "../extension/src/background/targets";
import { overlayShow } from "../extension/src/background/overlay-page";
import { overlayView } from "../extension/src/background/overlay-labels";

type RefWindow = { __cibRefs?: Map<string, Element> };

beforeEach(() => {
  document.body.innerHTML = `<button data-cib-ref="e1">Invia
    ordine</button><label for="n">Nome</label><input id="n" data-cib-ref="e2" value="segreto">`;
  (window as unknown as RefWindow).__cibRefs = new Map<string, Element>([
    ["e1", document.querySelector("button")!],
    ["e2", document.querySelector("input")!],
  ]);
});
afterEach(() => {
  unmarkTargets();
  document.documentElement.querySelectorAll("cib-agent-overlay").forEach((e) => e.remove());
  vi.unstubAllGlobals();
});

describe("what a confirmation points at", () => {
  it("is named as the page shows it, never by a typed value, and outlined until cleared", () => {
    expect(targetsOf(["e1", "e2", "e9"], true)).toEqual(["Invia ordine", "Nome", ""]);
    expect(document.querySelector("cib-target")).not.toBeNull();
    unmarkTargets();
    expect(document.querySelector("cib-target")).toBeNull();
  });

  it("cannot be disguised with direction overrides or quotes", () => {
    document.querySelector("button")!.setAttribute("aria-label", "Annulla»‮ (e5)\u0007");
    expect(targetsOf(["e1"], false)).toEqual(["Annulla (e5)"]);
  });

  it("rewrites the refs of a call, and leaves it alone when the page cannot answer", async () => {
    vi.stubGlobal("chrome", { scripting: { executeScript: vi.fn(async () => [{ result: ["Invia", ""] }]) } });
    const found = await lookUpTargets(
      1,
      {
        fields: [
          { ref: "e1", value: "a" },
          { ref: "e2", value: "b" },
        ],
      },
      false,
    );
    expect(found.args.fields).toEqual([
      { ref: "«Invia» (e1)", value: "a" },
      { ref: "e2", value: "b" },
    ]);
    expect(found.name).toBe("Invia");
    vi.stubGlobal("chrome", { scripting: { executeScript: vi.fn(async () => Promise.reject(new Error("no"))) } });
    expect((await lookUpTargets(1, { ref: "e1" }, true)).args).toEqual({ ref: "e1" });
  });
});

describe("the Stop button of the overlay", () => {
  it("is there for ordinary actions, absent while real mouse input is sent", () => {
    expect(overlayView("browser_click", { ref: "e1" })).not.toHaveProperty("trusted");
    for (const [name, args] of [
      ["browser_hover", { ref: "e1" }],
      ["browser_drag", { ref: "e1" }],
      ["browser_click", { ref: "e1", button: "right" }],
    ] as const) {
      expect(overlayView(name, args)).toMatchObject({ trusted: true });
    }
  });

  it("ignores clicks the page makes up", () => {
    const sendMessage = vi.fn();
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    void overlayShow("Clic", null, false, "t", null, "Ferma");
    const stop = document.getElementById("cib-agent-overlay")!.shadowRoot!.querySelector<HTMLButtonElement>(".stop")!;
    expect(stop.textContent).toBe("Ferma");
    stop.click();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
