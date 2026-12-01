// Every exported function is serialized by chrome.scripting.executeScript({ func }):
// no imports or module-scope references; all helpers live inside each function body.

/** Common accessibility and markup defects of the page, one section per kind. */
export function auditPage(tx: Record<string, string>): string {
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
  const MAX_EXAMPLES = 10;
  /** Whether the user cannot see the element, including through a hidden shadow host or our own overlay. */
  const isHidden = (el: Element): boolean => {
    // closest() stops at a shadow root: check the hosts too.
    for (let n: Element | undefined = el; n; n = (n.getRootNode() as Partial<ShadowRoot>).host)
      if (n.closest("[hidden],[aria-hidden=true],cib-agent-overlay,cib-selection")) return true;
    const cv = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof cv === "function") return !cv.call(el, { checkVisibilityCSS: true });
    for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).display === "none") return true;
    return false;
  };
  /** The visible elements matching a selector, shadow roots included. */
  const visible = (selector: string) => deepAll(document, selector).filter((el) => !isHidden(el));
  /** A short CSS selector, usable with browser_find. */
  const where = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    if (el.id) return `${tag}#${CSS.escape(el.id)}`;
    for (const name of ["name", "src", "href", "type"]) {
      const value = el.getAttribute(name);
      if (value && value.length <= 120) return `${tag}[${name}=${JSON.stringify(value)}]`;
    }
    const classes = Array.from(el.classList)
      .slice(0, 2)
      .map((c) => `.${CSS.escape(c)}`)
      .join("");
    return `${tag}${classes}`;
  };
  /** Collapses spaces; empty for no text. */
  const text = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  /** The text of the elements listed by id, as `aria-labelledby` does. */
  const byIds = (el: Element, ids: string) =>
    ids
      .split(/\s+/)
      .map((id) => text((el.getRootNode() as Document).getElementById?.(id)?.textContent))
      .join("");
  /** Whether assistive technology gets a name for the element (a simplification of the accname rules). */
  const named = (el: Element): boolean => {
    if (text(el.getAttribute("aria-label")) || text(el.getAttribute("title"))) return true;
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy && byIds(el, labelledBy)) return true;
    const labels = (el as HTMLInputElement).labels;
    if (labels && Array.from(labels).some((l) => text(l.textContent))) return true;
    if (el instanceof HTMLInputElement) {
      if (el.type === "submit" || el.type === "reset") return true;
      if (el.type === "button") return !!text(el.value);
      if (el.type === "image") return !!text(el.alt);
      return false;
    }
    if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) return false;
    return (
      !!text(el.textContent) ||
      Array.from(el.querySelectorAll("img[alt], [aria-label]")).some((c) => text(c.getAttribute("alt") ?? c.getAttribute("aria-label")))
    );
  };

  const sections: string[] = [];
  let total = 0;
  /** Adds one section of findings to the report, with a few examples. */
  const report = (title: string, found: string[]) => {
    if (!found.length) return;
    total += found.length;
    const more = found.length > MAX_EXAMPLES ? [`- ${f("audit.more", { n: found.length - MAX_EXAMPLES })}`] : [];
    sections.push([`${title} (${found.length})`, ...found.slice(0, MAX_EXAMPLES).map((f) => `- ${f}`), ...more].join("\n"));
  };

  if (!text(document.documentElement.getAttribute("lang"))) report(f("audit.lang"), ["html"]);
  if (!text(document.title)) report(f("audit.title"), ["head > title"]);
  if (!document.querySelector('meta[name="viewport"]')) report(f("audit.viewport"), ["head"]);
  report(f("audit.alt"), visible("img:not([alt])").map(where));
  report(f("audit.broken"), (visible("img[src]") as HTMLImageElement[]).filter((i) => i.complete && i.naturalWidth === 0).map(where));
  report(
    f("audit.labels"),
    visible("input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]), select, textarea")
      .filter((el) => !named(el))
      .map(where),
  );
  report(
    f("audit.names"),
    visible("button, a[href], [role=button], [role=link], input[type=button], input[type=image]")
      .filter((el) => !named(el))
      .map(where),
  );
  report(
    f("audit.iframes"),
    visible("iframe")
      .filter((el) => !named(el))
      .map(where),
  );
  const ids = new Map<string, number>();
  for (const el of Array.from(document.querySelectorAll("[id]"))) if (el.id) ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
  report(
    f("audit.ids"),
    Array.from(ids)
      .filter(([, n]) => n > 1)
      .map(([id, n]) => f("audit.idUsed", { id, n })),
  );
  const headings = visible("h1, h2, h3, h4, h5, h6");
  const outline: string[] = [];
  let previous = 0;
  for (const h of headings) {
    const level = Number(h.tagName[1]);
    if (previous && level > previous + 1) outline.push(f("audit.skip", { from: previous, to: level, text: JSON.stringify(text(h.textContent).slice(0, 60)) }));
    previous = level;
  }
  if (!headings.some((h) => h.tagName === "H1")) outline.unshift(f("audit.noH1"));
  report(f("audit.headings"), outline);
  report(
    f("audit.tabindex"),
    visible("[tabindex]")
      .filter((el) => Number(el.getAttribute("tabindex")) > 0)
      .map(where),
  );

  /** [r, g, b, a] of a computed color, undefined for formats we do not read. */
  const rgba = (c: string): number[] | undefined => {
    const m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(c);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : undefined;
  };
  /** Relative luminance of a color, as WCAG defines it for contrast. */
  const luminance = (c: number[]) => {
    const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  /** The solid color behind an element; undefined over images, gradients or translucent layers. */
  const background = (el: Element): number[] | undefined => {
    for (let n: Element | null = el; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.backgroundImage && s.backgroundImage !== "none") return undefined;
      const c = rgba(s.backgroundColor);
      if (!c) {
        if (s.backgroundColor) return undefined;
        continue;
      }
      if (c[3] === 1) return c;
      if (c[3]! > 0) return undefined;
    }
    return [255, 255, 255, 1];
  };
  const faint: string[] = [];
  for (const el of visible("body *").slice(0, 2000)) {
    if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && text(n.textContent))) continue;
    const s = getComputedStyle(el);
    const fg = rgba(s.color);
    const bg = fg && fg[3] === 1 ? background(el) : undefined;
    if (!fg || !bg) continue;
    const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
    const ratio = (hi! + 0.05) / (lo! + 0.05);
    const size = parseFloat(s.fontSize);
    const needed = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    if (ratio < needed) faint.push(f("audit.ratio", { where: where(el), ratio: ratio.toFixed(2), needed }));
  }
  report(f("audit.contrast"), faint);

  const head = total ? f("audit.found", { n: total }) : f("audit.none");
  return [`${head} ${f("audit.note")}`, ...sections].join("\n\n");
}

/** Load timings, Web Vitals and the heaviest resources of the current page load. */
export async function pagePerformance(tx: Record<string, string>): Promise<string> {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  /** The entries the browser buffered for a type, or none where the type is unsupported. */
  const buffered = (type: string): Promise<any[]> =>
    new Promise((resolve) => {
      try {
        const found: any[] = [];
        const observer = new PerformanceObserver((list) => found.push(...list.getEntries()));
        observer.observe({ type, buffered: true });
        setTimeout(() => {
          found.push(...observer.takeRecords());
          observer.disconnect();
          resolve(found);
        }, 100);
      } catch {
        resolve([]);
      }
    });
  /** Formats a duration, or "n/a" when not measured. */
  const ms = (v: number | undefined) => (v === undefined || v <= 0 ? f("audit.na") : `${Math.round(v)} ms`);
  /** Formats a size in kilobytes. */
  const kb = (v: number) => `${Math.round(v / 1024)} KB`;
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const fcp = performance.getEntriesByType("paint").find((e) => e.name === "first-contentful-paint")?.startTime;
  const [lcps, shifts, longTasks] = await Promise.all([buffered("largest-contentful-paint"), buffered("layout-shift"), buffered("longtask")]);
  const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
  /** The bytes a resource cost. */
  const bytes = (r: PerformanceResourceTiming) => r.transferSize || r.encodedBodySize || 0;
  /** One report line for a resource. */
  const line = (r: PerformanceResourceTiming) => `- ${Math.round(r.duration)} ms, ${kb(bytes(r))}, ${r.initiatorType}: ${r.name.slice(0, 300)}`;
  /** The five resources that score highest. */
  const top = (by: (r: PerformanceResourceTiming) => number) =>
    [...resources]
      .sort((a, b) => by(b) - by(a))
      .slice(0, 5)
      .map(line);
  const out = [
    `URL: ${location.href}`,
    `TTFB: ${ms(nav?.responseStart)}`,
    `DOMContentLoaded: ${ms(nav?.domContentLoadedEventEnd)}`,
    `Load: ${ms(nav?.loadEventEnd)}`,
    `First Contentful Paint: ${ms(fcp)}`,
    `Largest Contentful Paint: ${ms(lcps.at(-1)?.startTime)}`,
    `Cumulative Layout Shift: ${shifts.reduce((sum, s) => sum + (s.hadRecentInput ? 0 : s.value), 0).toFixed(3)}`,
    f("audit.longTasks", { n: longTasks.length, ms: ms(longTasks.reduce((sum, t) => sum + t.duration, 0)) }),
    f("audit.dom", { n: document.getElementsByTagName("*").length }),
    f("audit.document", { size: kb(nav?.transferSize ?? 0), n: resources.length, total: kb(resources.reduce((sum, r) => sum + bytes(r), 0)) }),
  ];
  if (resources.length) out.push("", f("audit.slowest"), ...top((r) => r.duration), "", f("audit.heaviest"), ...top(bytes));
  return out.join("\n");
}

/** Runs the axe-core injected before this (same isolated world) and writes its violations as text. */
export async function runAxe(tx: Record<string, string>): Promise<string> {
  /** Fills a text of `tx` with its `{name}` placeholders. */
  const f = (key: string, vars: Record<string, string | number> = {}) =>
    (tx[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  const axe = (globalThis as unknown as { axe?: { run: (context: unknown, options: unknown) => Promise<{ violations: any[] }> } }).axe;
  if (!axe) return f("audit.noAxe");
  const MAX_EXAMPLES = 5;
  // Our own overlay is not part of the page; frames are other documents, maybe of excluded sites.
  const { violations } = await axe.run({ exclude: ["cib-agent-overlay", "cib-selection"] }, { iframes: false, resultTypes: ["violations"] });
  const order = ["critical", "serious", "moderate", "minor"];
  violations.sort((a, b) => order.indexOf(a.impact) - order.indexOf(b.impact));
  const sections = violations.map((v) => {
    const more = v.nodes.length > MAX_EXAMPLES ? [`- ${f("audit.more", { n: v.nodes.length - MAX_EXAMPLES })}`] : [];
    const nodes = v.nodes.slice(0, MAX_EXAMPLES).map((n: { target: unknown[] }) => `- ${n.target.flat().join(" ")}`);
    return [`[${v.impact}] ${v.id}: ${v.help} (${v.nodes.length})`, v.helpUrl, ...nodes, ...more].join("\n");
  });
  const head = violations.length ? f("audit.violated", { n: violations.length }) : f("audit.noViolations");
  return [`${head} ${f("audit.axeNote")}`, ...sections].join("\n\n");
}
