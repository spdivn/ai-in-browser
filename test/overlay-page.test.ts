// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overlayHide, overlayShow, type Shown } from "../extension/src/background/overlay-page";
import { findElements, getPageText, readPage } from "../extension/src/background/page-scripts";
import { pageTexts } from "../extension/src/background/page-texts";

const tx = pageTexts();

// Nothing needs scrolling in these tests: the answer is immediate.
const show = (...args: Parameters<typeof overlayShow>) => overlayShow(...args) as Shown;
const host = () => document.getElementById("cib-agent-overlay");
const shadow = () => host()!.shadowRoot!;

type RefWindow = { __cibRefs?: Map<string, Element> };

beforeEach(() => {
  document.body.innerHTML = '<button data-cib-ref="e1">Invia</button>';
  (window as unknown as RefWindow).__cibRefs = new Map([["e1", document.querySelector("button")!]]);
});
afterEach(() => {
  host()?.remove();
  delete (window as unknown as RefWindow).__cibRefs;
  vi.useRealTimers();
});

describe("overlayShow", () => {
  it("creates one shadow host with the pill title and the action label", () => {
    show("Click", null, false, "Copilot is working here");
    show("Typing", null, false, "Copilot is working here");
    expect(document.querySelectorAll("#cib-agent-overlay")).toHaveLength(1);
    expect(host()!.parentElement).toBe(document.documentElement);
    expect(shadow().querySelector(".title")!.textContent).toBe("Copilot is working here · Typing");
    expect(document.body.textContent).not.toContain("Copilot");
  });

  it("uses a custom-element host with !important click-through styles", () => {
    show("Click", null, false, "t");
    const h = host()!;
    expect(h.localName).toBe("cib-agent-overlay");
    expect(h.style.getPropertyValue("pointer-events")).toBe("none");
    expect(h.style.getPropertyPriority("pointer-events")).toBe("important");
    expect(h.style.getPropertyPriority("z-index")).toBe("important");
    expect(shadow().querySelector("style")!.textContent).toContain(":host, * { pointer-events: none !important; }");
  });

  it("fades out and removes itself after the TTL when not refreshed", () => {
    vi.useFakeTimers();
    show("Click", null, false, "t");
    vi.advanceTimersByTime(15_000);
    show("Click", null, false, "t"); // refresh resets the TTL
    vi.advanceTimersByTime(19_000);
    expect(host()).not.toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(host()!.style.opacity).toBe("0");
    vi.advanceTimersByTime(400);
    expect(host()).toBeNull();
  });

  it("reports prefers-reduced-motion", () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce") })) as unknown as typeof window.matchMedia;
    try {
      expect(show("Click", null, false, "t")).toMatchObject({ reducedMotion: true, wait: 0 });
    } finally {
      window.matchMedia = orig;
    }
  });

  it("shows the cursor only for actions on an element", () => {
    show("Reading the page", null, false, "t");
    const cursor = shadow().querySelector<HTMLElement>(".cursor")!;
    expect(cursor.hidden).toBe(true);
    expect(shadow().querySelector(".title")!.textContent).toBe("t · Reading the page");
    show("Click", "e1", true, "t");
    expect(cursor.hidden).toBe(false);
    expect(shadow().querySelector(".label")!.textContent).toBe("Click");
    expect(shadow().querySelector(".title")!.textContent).toBe("t");
  });

  it("moves the cursor to the centre of the referenced element", () => {
    const btn = document.querySelector("button")!;
    btn.getBoundingClientRect = () => ({ left: 100, top: 200, width: 40, height: 20, right: 140, bottom: 220, x: 100, y: 200, toJSON() {} }) as DOMRect;
    const pos = show("Click", "e1", true, "t");
    expect(pos).toMatchObject({ x: 120, y: 210 });
    const cursor = shadow().querySelector<HTMLElement>(".cursor")!;
    expect(cursor.style.transform).toBe("translate(120px, 210px)");
    expect(cursor.classList.contains("click")).toBe(true);
  });

  it("falls back to the viewport centre for missing refs", () => {
    const pos = show("Scrolling down", "e99", false, "t");
    expect(pos).toMatchObject({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight * 0.6) });
    expect(shadow().querySelector(".cursor")!.classList.contains("click")).toBe(false);
  });

  it("ignores stale refs (re-tagged or detached elements)", () => {
    const btn = document.querySelector("button")!;
    btn.getBoundingClientRect = () => ({ left: 100, top: 200, width: 40, height: 20, right: 140, bottom: 220, x: 100, y: 200, toJSON() {} }) as DOMRect;
    btn.setAttribute("data-cib-ref", "e7");
    const centre = { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight * 0.6) };
    expect(show("Click", "e1", true, "t")).toMatchObject(centre);
    btn.setAttribute("data-cib-ref", "e1");
    btn.remove();
    expect(show("Click", "e1", true, "t")).toMatchObject(centre);
  });
});

describe("overlay cursor movement", () => {
  const at = (left: number, top: number) => () =>
    ({ left, top, width: 40, height: 20, right: left + 40, bottom: top + 20, x: left, y: top, toJSON() {} }) as DOMRect;
  let animate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    delete (window as unknown as { __cibCursor?: unknown }).__cibCursor;
    animate = vi.fn();
    (HTMLElement.prototype as any).animate = animate;
    document.querySelector("button")!.getBoundingClientRect = at(100, 200);
  });
  afterEach(() => delete (HTMLElement.prototype as any).animate);

  const frames = () => (animate.mock.calls.at(-1)![0] as { transform: string }[]).map((f) => f.transform);

  it("follows a curve sampled once per frame, from where it last was, even after the overlay is gone", () => {
    const first = show("Click", "e1", true, "t");
    expect(first.wait).toBeGreaterThan(200);
    expect(frames().length).toBeGreaterThan(10);
    expect(frames().at(-1)).toBe("translate(120px, 210px)");

    host()!.remove();
    document.querySelector("button")!.getBoundingClientRect = at(500, 400);
    show("Click", "e1", true, "t");
    expect(frames()[0]).toBe("translate(120px, 210px)");
    expect(frames().at(-1)).toBe("translate(520px, 410px)");
  });

  it("goes straight, for the given time, when following a drag", () => {
    show("Click", "e1", false, "t");
    const shown = show("Dragging", null, false, "t", { x: 320, y: 210, ms: 450 });
    expect(shown.wait).toBe(490);
    for (const f of frames()) expect(Number(/, ([\d.]+)px/.exec(f)![1])).toBeCloseTo(210);
    expect(animate.mock.calls.at(-1)![1]).toMatchObject({ duration: 450 });
  });
});

describe("page reading with the overlay shown", () => {
  it("never reports overlay content", () => {
    show("Click", "e1", true, "Copilot is working here");
    expect(readPage(tx)).not.toContain("Copilot");
    expect(getPageText(tx).text).not.toContain("Copilot");
    expect(findElements(tx, "Copilot")).toBe("No element found for: Copilot");
    expect(findElements(tx, "#cib-agent-overlay")).toBe("No element found for: #cib-agent-overlay");
  });
});

describe("overlayHide", () => {
  it("removes immediately and resolves true after a fresh frame", async () => {
    show("Click", null, false, "t");
    const p = overlayHide(true);
    expect(host()).toBeNull();
    await expect(p).resolves.toBe(true);
  });

  it("fades out then removes", () => {
    vi.useFakeTimers();
    show("Click", null, false, "t");
    void overlayHide(false);
    expect(host()!.style.opacity).toBe("0");
    vi.advanceTimersByTime(400);
    expect(host()).toBeNull();
  });

  it("is a no-op without overlay", async () => {
    await expect(overlayHide(true)).resolves.toBe(false);
  });
});
