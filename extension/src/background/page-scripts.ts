// Every exported function is serialized by chrome.scripting.executeScript({ func }):
// no imports or module-scope references; all helpers live inside each function body.

export type PageResult = { ok: true; text: string } | { ok: false; error: string };

type RefWindow = { __cibSeq?: number; __cibRefs?: Map<string, Element> };

/** Runs in the page: describes it as headings, text and interactive elements, each of these with a ref the click and type tools can use. */
export function readPage(tx: Record<string, string>): string {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  // Elements of the page and of its open shadow roots, in document order.
  const deepAll = (from: ParentNode, selector: string): Element[] => {
    const out: Element[] = [];
    for (const el of Array.from(from.querySelectorAll("*"))) {
      if (el.matches(selector)) out.push(el);
      if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, selector));
    }
    return out;
  };
  // Passwords, card data and one-time codes: the value is never returned.
  const isSecret = (el: Element): boolean =>
    el instanceof HTMLInputElement &&
    (el.type === "password" ||
      /^(cc-number|cc-csc|cc-exp\S*|one-time-code|current-password|new-password)$/i.test(el.autocomplete) ||
      /cvv|cvc|card.?number|iban|otp/i.test(`${el.name} ${el.id}`));
  const w = window as unknown as RefWindow;
  document.querySelectorAll("[data-cib-ref]").forEach((e) => e.removeAttribute("data-cib-ref"));
  w.__cibSeq = 0;
  w.__cibRefs = new Map();
  const MAX = 30000;
  const INTERACTIVE =
    "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[contenteditable]:not([contenteditable=false])";
  const BUTTON_INPUTS = ["submit", "button", "reset", "image"];
  /** Collapses spaces, shortens and quotes a value for one output line. */
  const q = (s: unknown) =>
    JSON.stringify(
      String(s ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80),
    );
  /** Whether the user cannot see the element, including through a hidden shadow host or our own overlay. */
  const isHidden = (el: Element): boolean => {
    // closest() stops at a shadow root: check the hosts too.
    for (let n: Element | undefined = el; n; n = (n.getRootNode() as Partial<ShadowRoot>).host)
      if (n.closest("[hidden],[aria-hidden=true],cib-agent-overlay,cib-selection")) return true;
    const cv = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof cv === "function") return !cv.call(el, { checkVisibilityCSS: true });
    if (getComputedStyle(el).visibility === "hidden") return true;
    for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).display === "none") return true;
    return false;
  };
  /** The element's text with spaces collapsed. */
  const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
  /** The accessible name of an element: ARIA label, form label, button value and so on. */
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria?.trim()) return aria;
    if (el instanceof HTMLInputElement && BUTTON_INPUTS.includes(el.type)) return el.value;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const byFor = el.id ? Array.from((el.getRootNode() as Document).querySelectorAll("label")).find((l) => l.htmlFor === el.id) : undefined;
      const lab = byFor ?? el.closest("label");
      const t = lab ? textOf(lab) : "";
      if (t) return t;
      return (el instanceof HTMLSelectElement ? "" : el.placeholder) || el.name || "";
    }
    return textOf(el) || el.getAttribute("title") || "";
  };
  /** The ARIA role of an element, explicit or implied by its tag. */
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

  const root = document.body ?? document.documentElement;
  const lines = [`Title: ${q(document.title)}`, `URL: ${location.href}`, ""];
  let count = 0;
  for (const el of deepAll(root, `h1,h2,h3,h4,h5,h6,${INTERACTIVE}`)) {
    if (count >= 500) {
      lines.push(f("ps.truncated"));
      break;
    }
    if (isHidden(el)) continue;
    if (/^H[1-6]$/.test(el.tagName)) {
      lines.push(`${el.tagName.toLowerCase()} ${q(textOf(el))}`);
      continue;
    }
    w.__cibSeq = (w.__cibSeq ?? 0) + 1;
    const ref = `e${w.__cibSeq}`;
    el.setAttribute("data-cib-ref", ref);
    w.__cibRefs.set(ref, el);
    count++;
    let line = `[${ref}] ${roleOf(el)} ${q(labelOf(el))}`;
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      if (el.checked) line += " checked";
    } else if ((el instanceof HTMLInputElement && !BUTTON_INPUTS.includes(el.type)) || el instanceof HTMLTextAreaElement) {
      if (el.value) line += isSecret(el) ? ' value="••••"' : ` value=${q(el.value)}`;
    } else if (el instanceof HTMLSelectElement) {
      const opts = Array.from(el.options);
      const labels = opts.slice(0, 20).map((o) => q(o.label || o.text));
      if (opts.length > 20) labels.push("…");
      line += ` value=${q(el.value)} options=[${labels.join(", ")}]`;
    } else if (el instanceof HTMLAnchorElement) {
      line += ` -> ${el.href}`;
    }
    if ((el as HTMLInputElement).disabled) line += " disabled";
    lines.push(line);
  }
  const out = lines.join("\n");
  const marker = `\n${f("ps.truncated")}`;
  return out.length > MAX ? out.slice(0, MAX - marker.length) + marker : out;
}

/** `next`: where the following call should start, when the page did not fit. */
export function getPageText(
  tx: Record<string, string>,
  offset = 0,
): { url: string; title: string; text: string; selection: string; total: number; next?: number } {
  // Elements of the page and of its open shadow roots, in document order.
  const deepAll = (from: ParentNode, selector: string): Element[] => {
    const out: Element[] = [];
    for (const el of Array.from(from.querySelectorAll("*"))) {
      if (el.matches(selector)) out.push(el);
      if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, selector));
    }
    return out;
  };
  // innerText stops at shadow roots: add what each of them shows.
  const deepText = (from: HTMLElement): string => {
    /** The visible text of an element; nothing for style, script and template tags. */
    const own = (el: Element) => (/^(STYLE|SCRIPT|TEMPLATE)$/.test(el.tagName) ? "" : ((el as HTMLElement).innerText ?? el.textContent ?? ""));
    const shadows = deepAll(from, "*").flatMap((h) => (h.shadowRoot && h.localName !== "cib-agent-overlay" ? Array.from(h.shadowRoot.children, own) : []));
    return [from.innerText || from.textContent || "", ...shadows].filter((t) => t.trim()).join("\n");
  };
  const MAX = 20000;
  const root = (document.body ?? document.documentElement) as HTMLElement;
  const raw = deepText(root)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const marker = `\n${tx["ps.truncated"]}`;
  const from = Math.max(0, Math.floor(offset) || 0);
  const cut = raw.length - from > MAX;
  const end = cut ? from + MAX - marker.length : raw.length;
  return {
    url: location.href,
    title: document.title,
    text: raw.slice(from, end) + (cut ? marker : ""),
    selection: String(window.getSelection?.() ?? "").slice(0, MAX),
    total: raw.length,
    ...(cut ? { next: end } : {}),
  };
}

/** Runs in the page: lists its links, optionally only those containing a filter. */
export function getLinks(tx: Record<string, string>, filter: string | null): string {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  // Elements of the page and of its open shadow roots, in document order.
  const deepAll = (from: ParentNode, selector: string): Element[] => {
    const out: Element[] = [];
    for (const el of Array.from(from.querySelectorAll("*"))) {
      if (el.matches(selector)) out.push(el);
      if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, selector));
    }
    return out;
  };
  const MAX = 200;
  const needle = (filter ?? "").toLowerCase();
  const seen = new Set<string>();
  const lines: string[] = [];
  let more = false;
  for (const a of deepAll(document, "a[href]") as HTMLAnchorElement[]) {
    if (!/^https?:/i.test(a.href)) continue;
    const label = (a.getAttribute("aria-label") || a.textContent || a.title || "").replace(/\s+/g, " ").trim().slice(0, 100);
    const line = `${label || f("ps.noText")} -> ${a.href}`;
    if (seen.has(line) || !line.toLowerCase().includes(needle)) continue;
    seen.add(line);
    if (lines.length >= MAX) {
      more = true;
      break;
    }
    lines.push(line);
  }
  if (more) lines.push(f("ps.linksCut"));
  return lines.join("\n") || f("ps.noLinks");
}

/** Runs in the page: converts its tables into markdown. */
export function getTables(tx: Record<string, string>): string {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  // Elements of the page and of its open shadow roots, in document order.
  const deepAll = (from: ParentNode, selector: string): Element[] => {
    const out: Element[] = [];
    for (const el of Array.from(from.querySelectorAll("*"))) {
      if (el.matches(selector)) out.push(el);
      if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, selector));
    }
    return out;
  };
  const MAX = 20000;
  /** The text of a table cell, safe to put in a markdown table. */
  const cell = (c: Element) => (c.textContent ?? "").replace(/\s+/g, " ").trim().replace(/\|/g, "\\|").slice(0, 200);
  const out: string[] = [];
  const tables = (deepAll(document, "table") as HTMLTableElement[]).filter((t) => !t.closest("[hidden],[aria-hidden=true],cib-agent-overlay,cib-selection"));
  tables.forEach((table, i) => {
    const rows = Array.from(table.rows).map((r) => Array.from(r.cells).map(cell));
    const width = Math.max(0, ...rows.map((r) => r.length));
    if (!width) return;
    /** One markdown row, padded to the table's width. */
    const line = (r: string[]) => `| ${Array.from({ length: width }, (_, c) => r[c] ?? "").join(" | ")} |`;
    const caption = table.caption ? `: ${cell(table.caption)}` : "";
    out.push([`${f("ps.table", { n: i + 1 })}${caption}`, line(rows[0]!), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n"));
  });
  const text = out.join("\n\n");
  if (!text) return f("ps.noTables");
  return text.length > MAX ? `${text.slice(0, MAX)}\n${f("ps.truncated")}` : text;
}

/** The element's box in document CSS px, after scrolling it into view. */
export function refRect(
  tx: Record<string, string>,
  ref: string,
): { ok: true; x: number; y: number; width: number; height: number } | { ok: false; error: string } {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const el = (window as unknown as RefWindow).__cibRefs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, error: f("ps.stale", { ref }) };
  el.scrollIntoView?.({ block: "center" });
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return { ok: false, error: f("ps.notVisible", { ref }) };
  return { ok: true, x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
}

/** Centres of two elements in the same viewport, for a trusted drag. */
export function dragPoints(
  tx: Record<string, string>,
  from: string,
  to: string,
): { ok: true; from: { x: number; y: number }; to: { x: number; y: number } } | { ok: false; error: string } {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const refs = (window as unknown as RefWindow).__cibRefs;
  /** The element a ref points to, only while it is still in the page and still carries that ref. */
  const find = (ref: string) => {
    const el = refs?.get(ref);
    return el && el.isConnected && el.getAttribute("data-cib-ref") === ref ? el : undefined;
  };
  const a = find(from);
  const b = find(to);
  if (!a || !b) return { ok: false, error: f("ps.stale", { ref: a ? to : from }) };
  a.scrollIntoView?.({ block: "center" });
  b.scrollIntoView?.({ block: "nearest" });
  /** The viewport coordinates of the middle of an element. */
  const centre = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  };
  const points = { from: centre(a), to: centre(b) };
  /** Whether a point is within the visible viewport. */
  const inside = (p: { x: number; y: number }) => p.x >= 0 && p.y >= 0 && p.x <= window.innerWidth && p.y <= window.innerHeight;
  if (!inside(points.from) || !inside(points.to)) return { ok: false, error: f("ps.dragApart") };
  return { ok: true, ...points };
}

/** Runs in the page: finds elements by text, label or CSS selector and gives each a ref. */
export function findElements(tx: Record<string, string>, query: string): string {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  // Elements of the page and of its open shadow roots, in document order.
  const deepAll = (from: ParentNode, selector: string): Element[] => {
    const out: Element[] = [];
    for (const el of Array.from(from.querySelectorAll("*"))) {
      if (el.matches(selector)) out.push(el);
      if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, selector));
    }
    return out;
  };
  const w = window as unknown as RefWindow;
  const refs = (w.__cibRefs ??= new Map());
  /** Collapses spaces, shortens and quotes a value for one output line. */
  const q = (s: unknown) =>
    JSON.stringify(
      String(s ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80),
    );
  /** Whether the user cannot see the element, including through a hidden shadow host or our own overlay. */
  const isHidden = (el: Element): boolean => {
    // closest() stops at a shadow root: check the hosts too.
    for (let n: Element | undefined = el; n; n = (n.getRootNode() as Partial<ShadowRoot>).host)
      if (n.closest("[hidden],[aria-hidden=true],cib-agent-overlay,cib-selection")) return true;
    const cv = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof cv === "function") return !cv.call(el, { checkVisibilityCSS: true });
    if (getComputedStyle(el).visibility === "hidden") return true;
    for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).display === "none") return true;
    return false;
  };
  /** The element's text with spaces collapsed. */
  const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
  const root = document.body ?? document.documentElement;
  let matches: Element[] = [];
  try {
    root.querySelector(query); // throws if it is not a selector, even on an empty page
    matches = deepAll(root, query).filter((el) => !isHidden(el));
  } catch {
    /* not a CSS selector: fall back to text search */
  }
  if (matches.length === 0) {
    const needle = query.toLowerCase();
    matches = deepAll(root, "*").filter(
      (el) =>
        !["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(el.tagName) &&
        textOf(el).toLowerCase().includes(needle) &&
        !Array.from(el.children).some((c) => textOf(c).toLowerCase().includes(needle)) &&
        !isHidden(el),
    );
  }
  if (matches.length === 0) return f("ps.noMatch", { query });
  return matches
    .slice(0, 20)
    .map((el) => {
      let ref = el.getAttribute("data-cib-ref");
      if (!ref || refs.get(ref) !== el) {
        w.__cibSeq = (w.__cibSeq ?? 0) + 1;
        ref = `e${w.__cibSeq}`;
        el.setAttribute("data-cib-ref", ref);
        refs.set(ref, el);
      }
      return `[${ref}] ${el.tagName.toLowerCase()} ${q(textOf(el))}`;
    })
    .join("\n");
}

/** Runs in the page: scrolls to the element with this ref and clicks it. */
export function clickRef(tx: Record<string, string>, ref: string): PageResult {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const refs = (window as unknown as RefWindow).__cibRefs;
  const el = refs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, error: f("ps.stale", { ref }) };
  el.scrollIntoView?.({ block: "center" });
  (el as HTMLElement).focus?.();
  if (el instanceof HTMLElement) el.click();
  else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view: window }));
  return { ok: true, text: f("ps.clicked", { ref }) };
}

export function typeRef(tx: Record<string, string>, ref: string, value: string): PageResult;
export function typeRef(tx: Record<string, string>, ref: string, value: string, animate: boolean): PageResult | Promise<PageResult>;
/** With `animate`, text fields fill up like under a keyboard before the final value is checked. */
export function typeRef(tx: Record<string, string>, ref: string, value: string, animate = false): PageResult | Promise<PageResult> {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  // Passwords, card data and one-time codes: the value is never returned.
  const isSecret = (el: Element): boolean =>
    el instanceof HTMLInputElement &&
    (el.type === "password" ||
      /^(cc-number|cc-csc|cc-exp\S*|one-time-code|current-password|new-password)$/i.test(el.autocomplete) ||
      /cvv|cvc|card.?number|iban|otp/i.test(`${el.name} ${el.id}`));
  const refs = (window as unknown as RefWindow).__cibRefs;
  const el = refs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, error: f("ps.stale", { ref }) };
  /** Collapses spaces, shortens and quotes a value for one output line. */
  const q = (s: unknown) =>
    JSON.stringify(
      String(s ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80),
    );
  const NOT_TEXT = ["checkbox", "radio", "file", "button", "submit", "reset", "image", "range", "color"];
  /** Tells the page's scripts that a field changed. */
  const fire = (t: Element) => {
    t.dispatchEvent(new Event("input", { bubbles: true }));
    t.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // Use the prototype setter so frameworks like React notice the change.
  const setValue = (t: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), "value")?.set;
    if (setter) setter.call(t, v);
    else t.value = v;
  };
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el instanceof HTMLInputElement && NOT_TEXT.includes(el.type)) return { ok: false, error: f("ps.notText", { ref, type: el.type }) };
    if (el.disabled || (!(el instanceof HTMLSelectElement) && el.readOnly)) return { ok: false, error: f("ps.disabled", { ref }) };
    el.scrollIntoView?.({ block: "center" });
    el.focus?.();
    if (el instanceof HTMLSelectElement) {
      const opts = Array.from(el.options);
      /** Collapses spaces, for comparing option labels. */
      const norm = (s: string) => s.replace(/\s+/g, " ").trim();
      const opt = opts.find((o) => o.value === value) ?? opts.find((o) => norm(o.text) === norm(value));
      if (!opt) {
        const labels = opts.slice(0, 20).map((o) => q(o.label || o.text));
        if (opts.length > 20) labels.push("…");
        return { ok: false, error: f("ps.noOption", { list: labels.join(", ") }) };
      }
      setValue(el, opt.value);
      fire(el);
      return { ok: true, text: f("ps.selected", { label: q(opt.label || opt.text), ref }) };
    }
    /** Writes the value, notifies the page and reports whether the field kept it. */
    const commit = (): PageResult => {
      setValue(el, value);
      fire(el);
      if (el.value !== value) {
        const actual = isSecret(el) ? f("ps.hidden") : q(el.value);
        return { ok: false, error: f("ps.rejected", { ref, actual }) };
      }
      return { ok: true, text: f("ps.typed", { ref }) };
    };
    // Number, date and similar inputs reject half-written values.
    const typable = el instanceof HTMLTextAreaElement || ["text", "search", "email", "url", "tel", "password"].includes(el.type);
    if (!animate || !typable) return commit();
    const chars = Array.from(value);
    // About 28 characters a second, but never more than 2.5 s for a long text.
    const size = Math.max(1, Math.ceil(chars.length / 70));
    return (async () => {
      for (let end = size; end < chars.length; end += size) {
        // Timers crawl in a hidden tab: finish at once.
        if (document.visibilityState === "hidden" || !el.isConnected) break;
        setValue(el, chars.slice(0, end).join(""));
        el.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 35));
      }
      return commit();
    })();
  }
  const attr = el.getAttribute("contenteditable");
  const editable =
    typeof (el as HTMLElement).isContentEditable === "boolean" ? (el as HTMLElement).isContentEditable : attr !== null && attr.toLowerCase() !== "false";
  if (el instanceof HTMLElement && editable) {
    el.scrollIntoView?.({ block: "center" });
    el.focus();
    let inserted: boolean;
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel?.removeAllRanges();
      sel?.addRange(range);
      inserted = typeof document.execCommand === "function" && document.execCommand("insertText", false, value);
    } catch {
      inserted = false;
    }
    if (!inserted) {
      el.textContent = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return { ok: true, text: f("ps.typed", { ref }) };
  }
  return { ok: false, error: f("ps.notField", { ref }) };
}

/** Focuses a contenteditable and selects its content so trusted input (CDP) replaces it; not ok for other elements. */
export function selectEditable(ref: string): PageResult {
  const el = (window as unknown as RefWindow).__cibRefs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref || !(el instanceof HTMLElement)) return { ok: false, error: "ref" };
  const attr = el.getAttribute("contenteditable");
  const editable = typeof el.isContentEditable === "boolean" ? el.isContentEditable : attr !== null && attr.toLowerCase() !== "false";
  if (!editable) return { ok: false, error: "not editable" };
  el.scrollIntoView?.({ block: "center" });
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  return { ok: true, text: "editable" };
}

/** Whether someone can see this page and wants movement. */
export function canAnimate(): boolean {
  return document.visibilityState !== "hidden" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Whether the keyboard still goes to the element. */
export function hasFocus(ref: string): boolean {
  const el = (window as unknown as RefWindow).__cibRefs?.get(ref);
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return !!el && !!active && (el === active || el.contains(active));
}

/** Runs in the page: the current text of the element with this ref. */
export function editableText(ref: string): PageResult {
  const el = (window as unknown as RefWindow).__cibRefs?.get(ref);
  if (!el || !el.isConnected) return { ok: false, error: "ref" };
  return { ok: true, text: (el as HTMLElement).innerText ?? el.textContent ?? "" };
}

/** With `smooth` (and a visible page) the page glides, and the result resolves once it stopped. */
export function scrollPage(tx: Record<string, string>, direction: string, ref?: string | null): PageResult;
export function scrollPage(tx: Record<string, string>, direction: string, ref: string | null, smooth: boolean): PageResult | Promise<PageResult>;
/** Runs in the page: scrolls the page or an element in a direction and reports where it ended up. */
export function scrollPage(tx: Record<string, string>, direction: string, ref?: string | null, smooth = false): PageResult | Promise<PageResult> {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const glide = smooth && document.visibilityState !== "hidden" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const behavior: ScrollBehavior = glide ? "smooth" : "auto";
  if (ref) {
    const refs = (window as unknown as RefWindow).__cibRefs;
    const el = refs?.get(ref);
    if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, error: f("ps.stale", { ref }) };
    el.scrollIntoView?.({ block: "center", behavior });
    return { ok: true, text: f("ps.inView", { ref }) };
  }
  const page = Math.round(window.innerHeight * 0.8);
  const side = Math.round(window.innerWidth * 0.8);
  if (direction === "top") window.scrollTo({ left: window.scrollX, top: 0, behavior });
  else if (direction === "bottom") window.scrollTo({ left: window.scrollX, top: document.documentElement.scrollHeight, behavior });
  else if (direction === "left") window.scrollBy({ left: -side, behavior });
  else if (direction === "right") window.scrollBy({ left: side, behavior });
  else window.scrollBy({ top: direction === "up" ? -page : page, behavior });
  const known = ["up", "down", "top", "bottom", "left", "right"];
  /** The result describing the final scroll position. */
  const done = (): PageResult => {
    const where = direction === "left" || direction === "right" ? `x=${Math.round(window.scrollX)}` : `y=${Math.round(window.scrollY)}`;
    return { ok: true, text: f("ps.scrolled", { direction: f(`ps.dir.${known.includes(direction) ? direction : "down"}`), where }) };
  };
  if (!glide) return done();
  return new Promise((resolve) => {
    const deadline = Date.now() + 1500;
    let last = "";
    let still = 0;
    /** Waits until the smooth scroll stops moving, or gives up after a while. */
    const tick = () => {
      const now = `${window.scrollX},${window.scrollY}`;
      still = now === last ? still + 1 : 0;
      last = now;
      if (still >= 4 || Date.now() > deadline) resolve(done());
      else setTimeout(tick, 16);
    };
    // The first frames of a smooth scroll have not moved yet.
    setTimeout(tick, 50);
  });
}

/**
 * Viewport metrics for a full page capture. extra: the height hidden inside the main inner scroll
 * container, for pages (typically SPAs) whose document does not scroll by itself.
 */
export function fullPageMetrics(): { width: number; height: number; extra: number; dpr: number } {
  const width = window.innerWidth;
  const height = window.innerHeight;
  let extra = 0;
  if (document.documentElement.scrollHeight <= height + 1) {
    let best = 0;
    for (const el of Array.from(document.querySelectorAll("*"))) {
      const hidden = el.scrollHeight - el.clientHeight;
      if (hidden <= 1 || el.clientWidth < width / 2) continue;
      const area = el.clientWidth * el.clientHeight;
      if (area > best && /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) {
        best = area;
        extra = hidden;
      }
    }
  }
  return { width, height, extra, dpr: window.devicePixelRatio || 1 };
}

/** Scrolls a ref into view and returns its centre in viewport CSS px, for trusted mouse input. */
export function refPoint(tx: Record<string, string>, ref: string): { ok: true; x: number; y: number } | { ok: false; error: string } {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const refs = (window as unknown as RefWindow).__cibRefs;
  const el = refs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, error: f("ps.stale", { ref }) };
  el.scrollIntoView?.({ block: "center" });
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return { ok: false, error: f("ps.notVisible", { ref }) };
  return { ok: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
}

/** Whether the page shows `text` and/or a visible element matching `selector` (state "gone": shows neither). */
export function waitCheck(tx: Record<string, string>, text: string | null, selector: string | null, state: string): { met: boolean; error?: string } {
  // Elements of the page and of its open shadow roots, in document order.
  const deepAll = (from: ParentNode, selector: string): Element[] => {
    const out: Element[] = [];
    for (const el of Array.from(from.querySelectorAll("*"))) {
      if (el.matches(selector)) out.push(el);
      if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, selector));
    }
    return out;
  };
  // innerText stops at shadow roots: add what each of them shows.
  const deepText = (from: HTMLElement): string => {
    /** The visible text of an element; nothing for style, script and template tags. */
    const own = (el: Element) => (/^(STYLE|SCRIPT|TEMPLATE)$/.test(el.tagName) ? "" : ((el as HTMLElement).innerText ?? el.textContent ?? ""));
    const shadows = deepAll(from, "*").flatMap((h) => (h.shadowRoot ? Array.from(h.shadowRoot.children, own) : []));
    return [from.innerText || from.textContent || "", ...shadows].filter((t) => t.trim()).join("\n");
  };
  /** Whether the user cannot see the element, including through a hidden shadow host or our own overlay. */
  const isHidden = (el: Element): boolean => {
    // closest() stops at a shadow root: check the hosts too.
    for (let n: Element | undefined = el; n; n = (n.getRootNode() as Partial<ShadowRoot>).host)
      if (n.closest("[hidden],[aria-hidden=true],cib-agent-overlay,cib-selection")) return true;
    const cv = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof cv === "function") return !cv.call(el, { checkVisibilityCSS: true });
    if (getComputedStyle(el).visibility === "hidden") return true;
    for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).display === "none") return true;
    return false;
  };
  /** Normalizes text for case-insensitive matching. */
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const root = (document.body ?? document.documentElement) as HTMLElement;
  let present = true;
  if (text) present = norm(deepText(root)).includes(norm(text));
  if (selector) {
    let els: Element[];
    try {
      root.querySelector(selector);
      els = deepAll(root, selector);
    } catch {
      return { met: false, error: (tx["ps.badSelector"] ?? "").replace("{selector}", selector) };
    }
    present &&= els.some((el) => !isHidden(el));
  }
  return { met: state === "gone" ? !present : present };
}
