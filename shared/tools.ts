export type ToolKind = "read" | "action";

export interface ParamSpec {
  type: "string" | "number" | "array";
  description: string;
  optional?: boolean;
  enum?: string[];
  /** For "array": the fields of each item (an object). */
  items?: Record<string, ParamSpec>;
}

export interface ToolSpec {
  name: string;
  description: string;
  kind: ToolKind;
  params: Record<string, ParamSpec>;
}

export const KEYS = ["Enter", "Tab", "Escape", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"];

const ref: ParamSpec = { type: "string", description: "Element ref like e12 from browser_read_page or browser_find" };

/** browser_navigate pseudo-URLs that move in the tab's history instead of loading a URL. */
export const HISTORY_STEPS = ["back", "forward", "reload"];
export const isHistoryStep = (url: unknown): boolean => HISTORY_STEPS.includes(url as string);

export const MAX_FORM_FIELDS = 20;
export const MAX_WAIT_SECONDS = 30;

export const TOOLS: ToolSpec[] = [
  { name: "browser_tabs_list", kind: "read", description: "List open browser tabs (id, title, url). The current target tab is marked with *.", params: {} },
  {
    name: "browser_tab_select",
    kind: "read",
    description: "Make a tab the target of subsequent browser_* tools (stays in the background; the user's active tab is not changed).",
    params: { tabId: { type: "number", description: "Tab id from browser_tabs_list" } },
  },
  { name: "browser_get_page_text", kind: "read", description: "Return title, URL and visible text of the target tab (max 20000 chars).", params: {} },
  {
    name: "browser_read_page",
    kind: "read",
    description:
      "Return a simplified accessibility tree of the target tab. Interactive elements have refs like [e12] usable with browser_click/browser_type/browser_scroll. Refs are invalidated by the next browser_read_page.",
    params: {},
  },
  {
    name: "browser_find",
    kind: "read",
    description: "Find elements by visible text or CSS selector in the target tab; returns refs.",
    params: { query: { type: "string", description: "Visible text or CSS selector" } },
  },
  {
    name: "browser_screenshot",
    kind: "read",
    description: "JPEG screenshot of the target tab: the visible area, or the whole page with area 'full'.",
    params: { area: { type: "string", description: "visible (default) or full", enum: ["visible", "full"], optional: true } },
  },
  { name: "browser_console", kind: "read", description: "Console messages, uncaught exceptions and browser log entries of the target tab.", params: {} },
  {
    name: "browser_network",
    kind: "read",
    description:
      "Network requests of the target tab (method, status, type, URL). Recording starts with the first browser_console, browser_network or browser_set_viewport call: reload the page afterwards to see its load requests.",
    params: {},
  },
  {
    name: "browser_evaluate",
    kind: "action",
    description:
      "Run JavaScript in the target tab and return the result as JSON (top-level await allowed, max 10 s). Use it to measure: getBoundingClientRect, getComputedStyle, DOM queries.",
    params: { code: { type: "string", description: "JavaScript; the value of the last expression is returned" } },
  },
  {
    name: "browser_set_viewport",
    kind: "action",
    description:
      "Emulate a viewport size in CSS px on the target tab (e.g. width 1440 or 402; under 768 emulates mobile). Screenshots then have 1 image px per CSS px. Lasts until the end of the answer. Omit width to reset.",
    params: {
      width: { type: "number", description: "Viewport width", optional: true },
      height: { type: "number", description: "Viewport height (default 900)", optional: true },
    },
  },
  {
    name: "browser_navigate",
    kind: "action",
    description: "Navigate the target tab to a URL, go 'back' / 'forward', or 'reload' it.",
    params: { url: { type: "string", description: "Absolute URL, 'back', 'forward' or 'reload'" } },
  },
  {
    name: "browser_wait_for",
    kind: "read",
    description:
      "Wait until the target tab shows a text and/or a visible element matching a CSS selector (state 'gone': until it disappears). Polls every 250 ms. Use it after actions that load content asynchronously.",
    params: {
      text: { type: "string", description: "Visible text to wait for (case-insensitive)", optional: true },
      selector: { type: "string", description: "CSS selector of an element to wait for", optional: true },
      state: { type: "string", description: "visible (default) or gone", enum: ["visible", "gone"], optional: true },
      timeout: { type: "number", description: `Seconds, default 10, max ${MAX_WAIT_SECONDS}`, optional: true },
    },
  },
  { name: "browser_click", kind: "action", description: "Click an element by ref.", params: { ref } },
  {
    name: "browser_hover",
    kind: "action",
    description: "Move the mouse over an element by ref (trusted input), e.g. to open hover menus or tooltips.",
    params: { ref },
  },
  {
    name: "browser_type",
    kind: "action",
    description:
      "Replace the value of a text input/textarea/contenteditable element by ref, or choose a <select> option by value or visible text. Use browser_click for checkboxes, radios and buttons.",
    params: { ref, text: { type: "string", description: "Text to set" } },
  },
  {
    name: "browser_fill_form",
    kind: "action",
    description: `Fill several fields at once, in order, like browser_type for each one (max ${MAX_FORM_FIELDS}). Stops at the first field that fails.`,
    params: {
      fields: {
        type: "array",
        description: "Fields to fill",
        items: { ref, value: { type: "string", description: "Text to set, or the <select> option" } },
      },
    },
  },
  {
    name: "browser_press_key",
    kind: "action",
    description: "Press a keyboard key in the target tab (trusted input).",
    params: { key: { type: "string", description: "Key name", enum: KEYS } },
  },
  {
    name: "browser_scroll",
    kind: "action",
    description: "Scroll the page up/down, or scroll an element (ref) into view.",
    params: { direction: { type: "string", description: "up or down", enum: ["up", "down"], optional: true }, ref: { ...ref, optional: true } },
  },
  {
    name: "browser_tab_new",
    kind: "action",
    description: "Open a new background tab with a URL and make it the target (the user's active tab is not changed).",
    params: { url: { type: "string", description: "Absolute URL" } },
  },
  { name: "browser_tab_close", kind: "action", description: "Close a tab by id.", params: { tabId: { type: "number", description: "Tab id" } } },
];

export function toolByName(name: string): ToolSpec | undefined {
  return TOOLS.find((t) => t.name === name);
}
