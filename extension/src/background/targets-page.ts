// Serialized by chrome.scripting.executeScript({ func }): no imports or module-scope references.

/** The visible names of the elements behind some refs; with `mark`, also outlines them on the page. */
export function targetsOf(refs: string[], mark: boolean): string[] {
  type TargetsWindow = { __cibRefs?: Map<string, Element>; __cibUnmark?: () => void };
  const w = window as unknown as TargetsWindow;
  const found = refs.map((ref) => {
    const el = w.__cibRefs?.get(ref);
    return el && el.isConnected && el.getAttribute("data-cib-ref") === ref ? el : undefined;
  });
  /** A short name of an element, for the confirmation card. */
  const nameOf = (el: Element): string => {
    const field = el as HTMLInputElement;
    const label = field.labels?.[0]?.textContent;
    const raw =
      el.getAttribute("aria-label") ||
      label ||
      (el instanceof HTMLInputElement && ["submit", "button", "reset"].includes(el.type) ? el.value : "") ||
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.placeholder || el.name : el.textContent) ||
      el.getAttribute("title") ||
      "";
    // The page chooses this text: no line breaks, direction overrides or quotes that could disguise the card.
    return raw
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}«»]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
  };
  const names = found.map((el) => (el ? nameOf(el) : ""));
  const elements = found.filter((el): el is Element => !!el);
  if (!mark || elements.length === 0) return names;

  w.__cibUnmark?.();
  const host = document.createElement("cib-target");
  host.id = "cib-agent-target";
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483646";
  const root = host.attachShadow({ mode: "closed" });
  elements[0]!.scrollIntoView?.({ block: "center", inline: "nearest" });
  const boxes = elements.map(() => {
    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;border:3px solid #f59f00;border-radius:6px;box-shadow:0 0 0 4px rgba(245,159,0,.35);pointer-events:none;box-sizing:border-box";
    root.append(box);
    return box;
  });
  /** Keeps the outlines over their elements. */
  const place = () =>
    elements.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      Object.assign(boxes[i]!.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    });
  place();
  document.documentElement.append(host);
  window.addEventListener("scroll", place, true);
  window.addEventListener("resize", place);
  // Cards expire after a minute: never leave the outline behind.
  const timer = setTimeout(() => w.__cibUnmark?.(), 65_000);
  w.__cibUnmark = () => {
    clearTimeout(timer);
    window.removeEventListener("scroll", place, true);
    window.removeEventListener("resize", place);
    host.remove();
    delete w.__cibUnmark;
  };
  return names;
}

/** Removes the outlines from the page. */
export function unmarkTargets(): boolean {
  (window as unknown as { __cibUnmark?: () => void }).__cibUnmark?.();
  return true;
}
