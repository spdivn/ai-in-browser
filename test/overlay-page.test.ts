// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overlayHide, overlayShow } from "../extension/src/background/overlay-page";
import { findElements, getPageText, readPage } from "../extension/src/background/page-scripts";

const host = () => document.getElementById("cib-agent-overlay");
const shadow = () => host()!.shadowRoot!;

beforeEach(() => {
  document.body.innerHTML = '<button data-cib-ref="e1">Invia</button>';
});
afterEach(() => {
  host()?.remove();
  vi.useRealTimers();
});

describe("overlayShow", () => {
  it("creates one shadow host with the pill title and the action label", () => {
    overlayShow("Clic", null, false, "Copilot sta lavorando qui");
    overlayShow("Digitazione", null, false, "Copilot sta lavorando qui");
    expect(document.querySelectorAll("#cib-agent-overlay")).toHaveLength(1);
    expect(host()!.parentElement).toBe(document.documentElement);
    expect(shadow().querySelector(".title")!.textContent).toBe("Copilot sta lavorando qui");
    expect(shadow().querySelector(".label")!.textContent).toBe("Digitazione");
    expect(document.body.textContent).not.toContain("Copilot");
  });

  it("moves the cursor to the centre of the referenced element", () => {
    const btn = document.querySelector("button")!;
    btn.getBoundingClientRect = () => ({ left: 100, top: 200, width: 40, height: 20, right: 140, bottom: 220, x: 100, y: 200, toJSON() {} }) as DOMRect;
    const pos = overlayShow("Clic", "e1", true, "t");
    expect(pos).toEqual({ x: 120, y: 210 });
    const cursor = shadow().querySelector<HTMLElement>(".cursor")!;
    expect(cursor.style.transform).toBe("translate(120px, 210px)");
    expect(cursor.classList.contains("click")).toBe(true);
  });

  it("falls back to the viewport centre for missing refs", () => {
    const pos = overlayShow("Scorrimento giù", "e99", false, "t");
    expect(pos).toEqual({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight * 0.6) });
    expect(shadow().querySelector(".cursor")!.classList.contains("click")).toBe(false);
  });
});

describe("page reading with the overlay shown", () => {
  it("never reports overlay content", () => {
    overlayShow("Clic", "e1", true, "Copilot sta lavorando qui");
    expect(readPage()).not.toContain("Copilot");
    expect(getPageText().text).not.toContain("Copilot");
    expect(findElements("Copilot")).toBe("Nessun elemento trovato per: Copilot");
    expect(findElements("#cib-agent-overlay")).toBe("Nessun elemento trovato per: #cib-agent-overlay");
  });
});

describe("overlayHide", () => {
  it("removes immediately when asked", () => {
    overlayShow("Clic", null, false, "t");
    overlayHide(true);
    expect(host()).toBeNull();
  });

  it("fades out then removes", () => {
    vi.useFakeTimers();
    overlayShow("Clic", null, false, "t");
    overlayHide(false);
    expect(host()!.style.opacity).toBe("0");
    vi.advanceTimersByTime(400);
    expect(host()).toBeNull();
  });

  it("is a no-op without overlay", () => {
    expect(() => overlayHide(true)).not.toThrow();
  });
});
