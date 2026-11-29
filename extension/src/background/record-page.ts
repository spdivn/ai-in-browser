// Serialized by chrome.scripting.executeScript({ func }): no imports or module-scope references.

/** Reports the user's own clicks, field changes and key presses as Playwright lines, until told to stop. */
export function recordUser(on: boolean, root: string): void {
  type RecordWindow = { __cibStopRecording?: () => void };
  const w = window as unknown as RecordWindow;
  w.__cibStopRecording?.();
  if (!on) return;
  /** Quotes a string for the generated test code. */
  const q = (s: string) => JSON.stringify(s);
  /** Collapses spaces; empty for no text. */
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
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
  const locator = (el: Element): string => {
    const testId = el.getAttribute("data-testid");
    if (testId) return `${root}.getByTestId(${q(testId)})`;
    const tag = el.tagName.toLowerCase();
    const name = clean(el.getAttribute("aria-label")) || (tag === "button" || tag === "a" ? clean(el.textContent) : "");
    const role = el.getAttribute("role") ?? (tag === "button" ? "button" : tag === "a" ? "link" : "");
    if (role && name && name.length <= 60) return `${root}.getByRole(${q(role)}, { name: ${q(name)} })`;
    const label = clean((el as HTMLInputElement).labels?.[0]?.textContent);
    if (label && label.length <= 60 && tag !== "select") return `${root}.getByLabel(${q(label)})`;
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return `${root}.getByPlaceholder(${q(placeholder)})`;
    return `${root}.locator(${q(css(el))})`;
  };
  /** Sends one recorded line to the extension. */
  const send = (line: string) => void chrome.runtime.sendMessage({ type: "recorded", line: `await ${line};` }).catch(() => {});
  /** Whether the element takes a value (typed or selected) rather than a click. */
  const isField = (el: Element) =>
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el instanceof HTMLInputElement && !["button", "submit", "reset", "checkbox", "radio", "file", "image"].includes(el.type));
  // The innermost element inside open shadow roots.
  const targetOf = (e: Event) => (e.composedPath()[0] ?? e.target) as Element;
  /** Records a click. */
  const click = (e: Event) => {
    // Only what the user does: a script of the page must not write into the test.
    if (!e.isTrusted) return;
    const el = targetOf(e).closest("button,a,input,select,textarea,label,summary,[role],[onclick]") ?? targetOf(e);
    // Clicking into a field is implied by the value it gets.
    if (isField(el) || el instanceof HTMLLabelElement) return;
    send(`${locator(el)}.click()`);
  };
  /** Records the new value of a field, never the value of a password. */
  const change = (e: Event) => {
    if (!e.isTrusted) return;
    const el = targetOf(e) as HTMLInputElement;
    if (!isField(el)) return;
    const secret = el instanceof HTMLInputElement && el.type === "password";
    if (el instanceof HTMLSelectElement) send(`${locator(el)}.selectOption(${q(el.value)})`);
    else send(`${locator(el)}.fill(${secret ? "process.env.TEST_PASSWORD!" : q(el.value)})`);
  };
  /** Records Enter and Escape. */
  const key = (e: KeyboardEvent) => {
    const el = targetOf(e);
    if (!e.isTrusted || (e.key !== "Enter" && e.key !== "Escape") || el instanceof HTMLTextAreaElement) return;
    // Enter on a button or link also clicks it, and the click is recorded.
    if (e.key === "Enter" && el.closest("button,a,summary")) return;
    send(`page.keyboard.press(${q(e.key)})`);
  };
  document.addEventListener("click", click, true);
  document.addEventListener("change", change, true);
  document.addEventListener("keydown", key, true);
  // An iframe that (re)loads has none of these listeners yet.
  const loaded = (e: Event) => {
    if (e.target instanceof HTMLIFrameElement) void chrome.runtime.sendMessage({ type: "frame.loaded" }).catch(() => {});
  };
  document.addEventListener("load", loaded, true);
  w.__cibStopRecording = () => {
    document.removeEventListener("click", click, true);
    document.removeEventListener("change", change, true);
    document.removeEventListener("keydown", key, true);
    document.removeEventListener("load", loaded, true);
    delete w.__cibStopRecording;
  };
}
