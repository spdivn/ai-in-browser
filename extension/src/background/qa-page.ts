// Every exported function is serialized by chrome.scripting.executeScript({ func }):
// no imports or module-scope references; all helpers live inside each function body.

/** Box model and the computed styles that usually explain a layout or readability problem. */
export function stylesOf(tx: Record<string, string>, ref: string): { ok: boolean; text: string } {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const el = (window as unknown as { __cibRefs?: Map<string, Element> }).__cibRefs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, text: f("ps.refGone") };
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const props = [
    "display",
    "position",
    "z-index",
    "box-sizing",
    "width",
    "height",
    "margin",
    "padding",
    "border",
    "overflow",
    "flex",
    "flex-direction",
    "align-items",
    "justify-content",
    "gap",
    "grid-template-columns",
    "color",
    "background-color",
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "text-align",
    "opacity",
    "visibility",
    "pointer-events",
    "cursor",
    "transform",
  ];
  const lines = [
    `<${el.tagName.toLowerCase()}> ${f("ps.box", { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })}`,
    ...props.flatMap((p) => {
      const v = s.getPropertyValue(p);
      return v && v !== "none" && v !== "auto" && v !== "normal" ? [`${p}: ${v}`] : [];
    }),
  ];
  return { ok: true, text: lines.join("\n") };
}

/** Raw entries of web storage; the caller masks the secrets. */
export function readStorage(kind: "local" | "session"): [string, string][] {
  const store = kind === "session" ? sessionStorage : localStorage;
  const out: [string, string][] = [];
  for (let i = 0; i < store.length && i < 200; i++) {
    const key = store.key(i)!;
    out.push([key, String(store.getItem(key)).slice(0, 2000)]);
  }
  return out;
}

/** Puts a file made from `content` into a file input: nothing is read from the user's disk. */
export function uploadFile(tx: Record<string, string>, ref: string, name: string, content: string, mimeType: string): { ok: boolean; text: string } {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const el = (window as unknown as { __cibRefs?: Map<string, Element> }).__cibRefs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, text: f("ps.refGone") };
  if (!(el instanceof HTMLInputElement) || el.type !== "file") return { ok: false, text: f("ps.notFile") };
  const data = new DataTransfer();
  data.items.add(new File([content], name, { type: mimeType }));
  el.files = data.files;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, text: f("ps.fileSet", { name, n: content.length, ref }) };
}

/** A Playwright locator for the element, most readable first; and whether it holds a password. */
export function locatorOf(ref: string): { locator: string; secret: boolean; select: boolean } | null {
  const el = (window as unknown as { __cibRefs?: Map<string, Element> }).__cibRefs?.get(ref);
  if (!el || !el.isConnected) return null;
  /** Quotes a string for the generated test code. */
  const q = (s: string) => JSON.stringify(s);
  /** Collapses spaces; empty for no text. */
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const secret = el instanceof HTMLInputElement && el.type === "password";
  const select = el instanceof HTMLSelectElement;
  /** A CSS selector that reaches the element. */
  const css = (node: Element): string => {
    const parts: string[] = [];
    for (let n: Element | null = node; n && n !== document.documentElement; n = n.parentElement) {
      if (n.id) {
        parts.unshift(`#${CSS.escape(n.id)}`);
        break;
      }
      const tag = n.tagName.toLowerCase();
      const same = Array.from(n.parentElement?.children ?? []).filter((c) => c.tagName === n!.tagName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    return parts.join(" > ");
  };
  /** Chooses the most robust Playwright locator: test id, role and name, label, placeholder, then CSS. */
  const make = (): string => {
    const testId = el.getAttribute("data-testid");
    if (testId) return `page.getByTestId(${q(testId)})`;
    const tag = el.tagName.toLowerCase();
    const name = clean(el.getAttribute("aria-label")) || (tag === "button" || tag === "a" ? clean(el.textContent) : "");
    const role = el.getAttribute("role") ?? (tag === "button" ? "button" : tag === "a" ? "link" : "");
    if (role && name && name.length <= 60) return `page.getByRole(${q(role)}, { name: ${q(name)} })`;
    const label = clean((el as HTMLInputElement).labels?.[0]?.textContent);
    if (label && label.length <= 60 && !select) return `page.getByLabel(${q(label)})`;
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return `page.getByPlaceholder(${q(placeholder)})`;
    return `page.locator(${q(css(el))})`;
  };
  return { locator: make(), secret, select };
}

/** Where an element is on screen, if all of it can be seen. */
export function viewportRect(ref: string): { x: number; y: number; width: number; height: number; dpr: number } | null {
  const el = (window as unknown as { __cibRefs?: Map<string, Element> }).__cibRefs?.get(ref);
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return null;
  return { x: r.x, y: r.y, width: r.width, height: r.height, dpr: devicePixelRatio };
}

/** Whether the page has something to fill in or a data table. */
export function pageShape(): { form: boolean; table: boolean } {
  const fields = document.querySelectorAll("form input:not([type=hidden]):not([type=search]):not([type=submit]), form textarea, form select");
  const table = Array.from(document.querySelectorAll("table")).some((t) => t.rows.length > 2 && !!t.querySelector("th"));
  return { form: fields.length > 1, table };
}

/** Puts the file the user picked (as base64) into a file input. */
export function uploadBytes(tx: Record<string, string>, ref: string, name: string, mimeType: string, data: string): { ok: boolean; text: string } {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const el = (window as unknown as { __cibRefs?: Map<string, Element> }).__cibRefs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref) return { ok: false, text: f("ps.refGone") };
  if (!(el instanceof HTMLInputElement) || el.type !== "file") return { ok: false, text: f("ps.notFile") };
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes], name, { type: mimeType }));
  el.files = transfer.files;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, text: f("ps.userFile", { ref, n: bytes.length }) };
}

/** The Playwright expression that reaches this frame: its iframe elements, from the page or from a frame found by address. */
export function framePath(): string {
  /** A CSS selector that reaches the element within its own document. */
  const css = (node: Element): string => {
    const parts: string[] = [];
    for (let n: Element | null = node; n && n !== n.ownerDocument.documentElement; n = n.parentElement) {
      if (n.id) {
        parts.unshift(`#${CSS.escape(n.id)}`);
        break;
      }
      const tag = n.tagName.toLowerCase();
      const same = Array.from(n.parentElement?.children ?? []).filter((c) => c.tagName === n!.tagName);
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    return parts.join(" > ");
  };
  let w: Window = window;
  const chain: string[] = [];
  // frameElement is only visible while the parent is of the same origin.
  while (w !== w.top && w.frameElement) {
    chain.unshift(`.frameLocator(${JSON.stringify(css(w.frameElement))})`);
    w = w.parent;
  }
  // The query is left out: it often carries tokens.
  const root = w === w.top ? "page" : `page.frames().find((f) => f.url().startsWith(${JSON.stringify(w.location.href.split(/[?#]/)[0])}))!`;
  return root + chain.join("");
}
