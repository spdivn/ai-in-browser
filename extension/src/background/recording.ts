import { t } from "../i18n";
import { isHistoryStep } from "../../../shared/tools";
import { parseRef, refsOf } from "./frames";
import { framePath, locatorOf } from "./qa-page";

/** What each ref of a call points at, read before acting (a click may remove the element). */
export type Located = Map<string, { locator: string; secret: boolean; select: boolean }>;

/** The tools whose effect a test can repeat. */
const REPEATABLE = new Set([
  "browser_navigate",
  "browser_tab_new",
  "browser_click",
  "browser_type",
  "browser_fill_form",
  "browser_press_key",
  "browser_hover",
  "browser_drag",
  "browser_wait_for",
  "browser_set_viewport",
]);

/** Whether a Playwright test can repeat what this tool does. */
export const isRepeatable = (name: string): boolean => REPEATABLE.has(name);

/** Never throws: an element that cannot be described becomes a comment in the test. */
export async function locate(tabId: number | undefined, args: Record<string, unknown>): Promise<Located> {
  const found: Located = new Map();
  if (tabId === undefined) return found;
  for (const ref of refsOf(args)) {
    const { frameId, local } = parseRef(ref);
    const target = frameId ? { tabId, frameIds: [frameId] } : { tabId };
    try {
      const [res] = await chrome.scripting.executeScript({ target, func: locatorOf, args: [local] });
      if (!res?.result) continue;
      const root = frameId ? (await chrome.scripting.executeScript({ target, func: framePath }))[0]?.result : "page";
      if (root) found.set(String(ref), { ...res.result, locator: res.result.locator.replace(/^page\./, () => `${root}.`) });
    } catch {
      /* the page cannot be scripted */
    }
  }
  return found;
}

/** Quotes a value for the generated test code. */
const q = (v: unknown) => JSON.stringify(String(v));

/** The Playwright lines of one successful call. */
export function testLines(name: string, args: Record<string, unknown>, found: Located): string[] {
  /** A TODO line for an element that could not be described. */
  const missing = (ref: unknown) => [t("bg.rec.todo", { name, ref: String(ref) })];
  /** Builds the line for an element, or the TODO when it is unknown. */
  const on = (ref: unknown, then: (l: { locator: string; secret: boolean; select: boolean }) => string) => {
    const target = found.get(String(ref));
    return target ? [`await ${then(target)};`] : missing(ref);
  };
  // Passwords never end up in the file.
  const fill = (ref: unknown, value: unknown) =>
    on(ref, (l) => (l.select ? `${l.locator}.selectOption(${q(value)})` : `${l.locator}.fill(${l.secret ? "process.env.TEST_PASSWORD!" : q(value)})`));
  switch (name) {
    case "browser_navigate":
    case "browser_tab_new": {
      if (isHistoryStep(args.url)) return [`await page.${args.url === "back" ? "goBack" : args.url === "forward" ? "goForward" : "reload"}();`];
      return [`await page.goto(${q(args.url)});`];
    }
    case "browser_click": {
      const how = args.button === "double" ? "dblclick()" : args.button === "right" ? 'click({ button: "right" })' : "click()";
      return on(args.ref, (l) => `${l.locator}.${how}`);
    }
    case "browser_type":
      return fill(args.ref, args.text);
    case "browser_fill_form":
      return (Array.isArray(args.fields) ? (args.fields as Record<string, unknown>[]) : []).flatMap((f) => fill(f.ref, f.value));
    case "browser_press_key":
      return [`await page.keyboard.press(${q(args.modifiers ? `${String(args.modifiers)}+${String(args.key)}` : args.key)});`];
    case "browser_hover":
      return on(args.ref, (l) => `${l.locator}.hover()`);
    case "browser_drag": {
      const to = found.get(String(args.toRef));
      return to ? on(args.ref, (l) => `${l.locator}.dragTo(${to.locator})`) : missing(args.toRef);
    }
    case "browser_wait_for": {
      const target = args.selector ? `page.locator(${q(args.selector)})` : `page.getByText(${q(args.text)})`;
      return [`await expect(${target}.first()).${args.state === "gone" ? "toBeHidden" : "toBeVisible"}();`];
    }
    case "browser_set_viewport":
      return args.width === undefined ? [] : [`await page.setViewportSize({ width: ${Number(args.width)}, height: ${Number(args.height ?? 900)} });`];
    default:
      return [];
  }
}

/** The whole spec. `startUrl`: where the first recorded call found the page. */
export function testFile(lines: string[], startUrl: string | undefined): string {
  const first = lines[0]?.startsWith("await page.goto(") ? [] : startUrl ? [`await page.goto(${q(startUrl)});`] : [];
  return [
    'import { expect, test } from "@playwright/test";',
    "",
    `test(${JSON.stringify(t("bg.rec.testName"))}, async ({ page }) => {`,
    ...[...first, ...lines].map((l) => `  ${l}`),
    "});",
    "",
  ].join("\n");
}
