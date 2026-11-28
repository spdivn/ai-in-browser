// Serialized by chrome.scripting.executeScript({ func }): no imports or module-scope references.

export interface PickedElement {
  selector: string;
  text: string;
  html: string;
}

/** Lets the user click an element of the page and describes it; null on Esc or after a minute. */
export function pickElement(hint: string): Promise<PickedElement | null> {
  type PickerWindow = { __cibCancelPick?: () => void };
  const w = window as unknown as PickerWindow;
  w.__cibCancelPick?.();
  return new Promise((resolve) => {
    const box = document.createElement("div");
    box.style.cssText =
      "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #7c3aed;border-radius:4px;background:rgba(124,58,237,.15);display:none";
    const label = document.createElement("div");
    label.textContent = hint;
    label.style.cssText =
      "position:fixed;z-index:2147483647;pointer-events:none;left:50%;top:8px;transform:translateX(-50%);padding:6px 12px;border-radius:999px;background:#7c3aed;color:#fff;font:13px system-ui,sans-serif";
    document.documentElement.append(box, label);

    const selectorOf = (el: Element): string => {
      const parts: string[] = [];
      for (let n: Element | null = el; n && n !== document.documentElement; n = n.parentElement) {
        if (n.id) {
          parts.unshift(`#${CSS.escape(n.id)}`);
          break;
        }
        const tag = n.tagName.toLowerCase();
        const same = n.parentElement ? Array.from(n.parentElement.children).filter((c) => c.tagName === n!.tagName) : [];
        parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
      }
      return parts.join(" > ");
    };
    const describe = (el: Element): PickedElement => {
      // Typed values (passwords, tokens in hidden fields) and scripts stay in the page.
      const copy = el.cloneNode(true) as Element;
      for (const e of [copy, ...Array.from(copy.querySelectorAll("*"))]) {
        if (e.matches("input,textarea")) e.removeAttribute("value");
        if (e.matches("textarea,script,style")) e.textContent = "";
      }
      const text = ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
      return { selector: selectorOf(el), text: text.slice(0, 500), html: copy.outerHTML.replace(/\s+/g, " ").slice(0, 1000) };
    };

    const move = (e: Event) => {
      const r = (e.target as Element).getBoundingClientRect();
      box.style.display = "block";
      box.style.left = `${r.left - 2}px`;
      box.style.top = `${r.top - 2}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
    };
    // The page must not react to the click that picks.
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const click = (e: Event) => {
      swallow(e);
      finish(describe(e.target as Element));
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      swallow(e);
      finish(null);
    };
    const events: [string, (e: any) => void][] = [
      ["mousemove", move],
      ["mousedown", swallow],
      ["mouseup", swallow],
      ["pointerdown", swallow],
      ["pointerup", swallow],
      ["click", click],
      ["keydown", key],
    ];
    function finish(result: PickedElement | null): void {
      clearTimeout(timer);
      for (const [name, fn] of events) window.removeEventListener(name, fn, true);
      box.remove();
      label.remove();
      delete w.__cibCancelPick;
      resolve(result);
    }
    for (const [name, fn] of events) window.addEventListener(name, fn, true);
    w.__cibCancelPick = () => finish(null);
    const timer = setTimeout(() => finish(null), 60_000);
  });
}
