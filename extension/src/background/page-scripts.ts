export type PageResult = { ok: true; text: string } | { ok: false; error: string };

export function readPage(): string {
  const w = window as unknown as { __cibSeq?: number };
  document.querySelectorAll("[data-cib-ref]").forEach((e) => e.removeAttribute("data-cib-ref"));
  w.__cibSeq = 0;
  const INTERACTIVE =
    "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[contenteditable=''],[contenteditable=true]";
  const BUTTON_INPUTS = ["submit", "button", "reset", "image"];
  const isHidden = (el: Element) => {
    if (el.closest("[hidden],[aria-hidden=true]")) return true;
    const s = getComputedStyle(el);
    return s.display === "none" || s.visibility === "hidden";
  };
  const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    if (el instanceof HTMLInputElement && BUTTON_INPUTS.includes(el.type)) return el.value;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const byFor = el.id ? Array.from(document.querySelectorAll("label")).find((l) => l.htmlFor === el.id) : undefined;
      const lab = byFor ?? el.closest("label");
      const t = lab ? textOf(lab) : "";
      if (t) return t;
      return (el instanceof HTMLSelectElement ? "" : el.placeholder) || el.name || "";
    }
    return textOf(el) || el.getAttribute("title") || "";
  };
  const roleOf = (el: Element): string => {
    const r = el.getAttribute("role");
    if (r) return r;
    switch (el.tagName) {
      case "A":
        return "link";
      case "BUTTON":
      case "SUMMARY":
        return "button";
      case "SELECT":
        return "combobox";
      case "TEXTAREA":
        return "textbox";
      case "INPUT": {
        const t = (el as HTMLInputElement).type;
        if (t === "checkbox" || t === "radio") return t;
        return BUTTON_INPUTS.includes(t) ? "button" : "textbox";
      }
      default:
        return "textbox";
    }
  };

  const lines = [`Title: ${document.title}`, `URL: ${location.href}`, ""];
  let count = 0;
  for (const el of Array.from(document.body.querySelectorAll(`h1,h2,h3,h4,h5,h6,${INTERACTIVE}`))) {
    if (count >= 500) {
      lines.push("… (troncato)");
      break;
    }
    if (isHidden(el)) continue;
    if (/^H[1-6]$/.test(el.tagName)) {
      lines.push(`${el.tagName.toLowerCase()} "${textOf(el)}"`);
      continue;
    }
    w.__cibSeq = (w.__cibSeq ?? 0) + 1;
    const ref = `e${w.__cibSeq}`;
    el.setAttribute("data-cib-ref", ref);
    count++;
    let line = `[${ref}] ${roleOf(el)} "${labelOf(el)}"`;
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      if (el.checked) line += " checked";
    } else if ((el instanceof HTMLInputElement && !BUTTON_INPUTS.includes(el.type)) || el instanceof HTMLTextAreaElement) {
      if (el.value) line += el instanceof HTMLInputElement && el.type === "password" ? ' value="••••"' : ` value="${el.value.slice(0, 80)}"`;
    } else if (el instanceof HTMLSelectElement) {
      line += ` value="${el.value}"`;
    } else if (el instanceof HTMLAnchorElement) {
      line += ` -> ${el.href}`;
    }
    if ((el as HTMLInputElement).disabled) line += " disabled";
    lines.push(line);
  }
  return lines.join("\n").slice(0, 30000);
}

export function getPageText(): { url: string; title: string; text: string } {
  const body = document.body as HTMLElement;
  const raw = body.innerText || body.textContent || "";
  return { url: location.href, title: document.title, text: raw.replace(/\n{3,}/g, "\n\n").trim().slice(0, 20000) };
}

export function findElements(query: string): string {
  const w = window as unknown as { __cibSeq?: number };
  const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
  let matches: Element[] = [];
  try {
    matches = Array.from(document.querySelectorAll(query));
  } catch {
    /* not a CSS selector: fall back to text search */
  }
  if (matches.length === 0) {
    const q = query.toLowerCase();
    matches = Array.from(document.body.querySelectorAll("*")).filter(
      (el) =>
        !["SCRIPT", "STYLE", "NOSCRIPT"].includes(el.tagName) &&
        textOf(el).toLowerCase().includes(q) &&
        !Array.from(el.children).some((c) => textOf(c).toLowerCase().includes(q)),
    );
  }
  if (matches.length === 0) return `Nessun elemento trovato per: ${query}`;
  return matches
    .slice(0, 20)
    .map((el) => {
      let ref = el.getAttribute("data-cib-ref");
      if (!ref) {
        w.__cibSeq = (w.__cibSeq ?? 0) + 1;
        ref = `e${w.__cibSeq}`;
        el.setAttribute("data-cib-ref", ref);
      }
      return `[${ref}] ${el.tagName.toLowerCase()} "${textOf(el).slice(0, 80)}"`;
    })
    .join("\n");
}

export function clickRef(ref: string): PageResult {
  if (!/^e\d+$/.test(ref)) return { ok: false, error: `Ref non valido: ${ref}` };
  const el = document.querySelector(`[data-cib-ref="${ref}"]`) as HTMLElement | null;
  if (!el) return { ok: false, error: `Elemento ${ref} non trovato: richiama browser_read_page.` };
  el.scrollIntoView?.({ block: "center" });
  el.focus?.();
  el.click();
  return { ok: true, text: `Click eseguito su ${ref}.` };
}

export function typeRef(ref: string, value: string): PageResult {
  if (!/^e\d+$/.test(ref)) return { ok: false, error: `Ref non valido: ${ref}` };
  const el = document.querySelector(`[data-cib-ref="${ref}"]`) as HTMLElement | null;
  if (!el) return { ok: false, error: `Elemento ${ref} non trovato: richiama browser_read_page.` };
  el.scrollIntoView?.({ block: "center" });
  el.focus?.();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    // Use the prototype setter so frameworks like React notice the change.
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, text: `Testo inserito in ${ref}.` };
  }
  if (el.isContentEditable || el.getAttribute("contenteditable") !== null) {
    const inserted = typeof document.execCommand === "function" && document.execCommand("insertText", false, value);
    if (!inserted) {
      el.textContent = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return { ok: true, text: `Testo inserito in ${ref}.` };
  }
  return { ok: false, error: `L'elemento ${ref} non è un campo di testo.` };
}

export function scrollPage(direction: string, ref?: string): PageResult {
  if (ref) {
    if (!/^e\d+$/.test(ref)) return { ok: false, error: `Ref non valido: ${ref}` };
    const el = document.querySelector(`[data-cib-ref="${ref}"]`);
    if (!el) return { ok: false, error: `Elemento ${ref} non trovato: richiama browser_read_page.` };
    el.scrollIntoView({ block: "center" });
    return { ok: true, text: `Elemento ${ref} visibile.` };
  }
  window.scrollBy(0, (direction === "up" ? -1 : 1) * Math.round(window.innerHeight * 0.8));
  return { ok: true, text: `Scroll ${direction === "up" ? "su" : "giù"} (y=${Math.round(window.scrollY)}).` };
}
