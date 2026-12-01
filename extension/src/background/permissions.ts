import { t } from "../i18n";
import { RESPONSIVE_WIDTHS, isHistoryStep, type ToolKind } from "../../../shared/tools";

/** "all": every action runs without confirmation, on any site (the user accepted a warning). */
export type Mode = "readonly" | "ask" | "auto" | "all";

export interface PermissionState {
  mode: Mode;
  allowlist: string[];
  /** Excluded sites: no tool may read or act on them. Missing in state saved by older versions. */
  blocklist?: string[];
}

export type Decision = { decision: "allow" } | { decision: "deny"; reason: string } | { decision: "ask"; canAlwaysAllow: boolean };

export const DEFAULT_PERMISSIONS: PermissionState = { mode: "ask", allowlist: [] };

/** The host name of an address, if it has one. */
export function hostOf(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

/** Whether the address is a page the extension never touches (browser pages, other extensions, the web store). */
export function isBlockedUrl(url?: string): boolean {
  if (!url) return false;
  return (
    /^(chrome|chrome-extension|chrome-untrusted|edge|brave|devtools|view-source):/i.test(url) ||
    /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url)
  );
}

/** Whether a host is in a list, directly or as a subdomain. */
function matches(host: string, list: string[]): boolean {
  return list.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Whether the user excluded the site of an address. */
export function isExcluded(state: PermissionState, url: string | undefined): boolean {
  const host = hostOf(url);
  return !!host && matches(host, state.blocklist ?? []);
}

/** Why a call on a site the user excluded is refused, in the current language. */
export const excludedReason = (): string => t("bg.excluded");
/** Why a call on a browser-internal page is refused, in the current language. */
export const protectedReason = (): string => t("bg.protected");
/** Why browser_evaluate is refused while the user keeps scripts off, in the current language. */
export const scriptsOffReason = (): string => t("bg.scriptsOff");

/** `url` is the page the tool works on, or the destination for browser_navigate/browser_tab_new; `scripts`: the user allowed browser_evaluate. */
export function decide(state: PermissionState, kind: ToolKind, url: string | undefined, tool?: string, scripts = true): Decision {
  if (isBlockedUrl(url)) return { decision: "deny", reason: protectedReason() };
  if (isExcluded(state, url)) return { decision: "deny", reason: excludedReason() };
  // Off by default: model-written code runs only once the user opts in, and even then never unseen (see below).
  if (tool === "browser_evaluate" && !scripts) return { decision: "deny", reason: scriptsOffReason() };
  if (kind === "read") return { decision: "allow" };
  if (state.mode === "readonly") return { decision: "deny", reason: t("bg.readonly") };
  if (state.mode === "all") return { decision: "allow" };
  // A script can read storage and cookies and send them anywhere: the allowlist never covers it.
  if (tool === "browser_evaluate") return { decision: "ask", canAlwaysAllow: false };
  const host = hostOf(url);
  if (state.mode === "auto") {
    if (host && matches(host, state.allowlist)) return { decision: "allow" };
    return { decision: "ask", canAlwaysAllow: !!host };
  }
  return { decision: "ask", canAlwaysAllow: false };
}

/** Adds `host` to one site list and removes it from the other: a site is either allowed or excluded. */
export function addToAllowlist(state: PermissionState, host: string): PermissionState {
  return {
    ...state,
    allowlist: state.allowlist.includes(host) ? state.allowlist : [...state.allowlist, host],
    blocklist: (state.blocklist ?? []).filter((h) => h !== host),
  };
}

/** Adds a host to the excluded sites, removing it from the allowed ones. */
export function addToBlocklist(state: PermissionState, host: string): PermissionState {
  const blocklist = state.blocklist ?? [];
  return {
    ...state,
    allowlist: state.allowlist.filter((h) => h !== host),
    blocklist: blocklist.includes(host) ? blocklist : [...blocklist, host],
  };
}

const MAX_SHOWN = 500;

/** A value inside a confirmation: when it is cut, the card says how much is not shown. */
const shown = (v: unknown): string => {
  const s = String(v);
  return s.length > MAX_SHOWN ? `${s.slice(0, MAX_SHOWN)}… (+${s.length - MAX_SHOWN})` : s;
};

/** The sentence of a confirmation card: exactly what the user is approving, and where. */
export function describeAction(name: string, args: Record<string, unknown>, url: string | undefined): string {
  const host = hostOf(url) ?? "browser";
  switch (name) {
    case "browser_click": {
      const key = args.button === "double" ? "action.doubleClick" : args.button === "right" ? "action.rightClick" : "action.click";
      return t(key, { ref: String(args.ref), host });
    }
    case "browser_drag":
      return t("action.drag", { ref: String(args.ref), to: String(args.toRef), host });
    case "browser_dialog": {
      if (args.action !== "accept") return t("action.dialogDismiss", { host });
      // The whole text: the user approves what will be submitted.
      return args.text === undefined ? t("action.dialogAccept", { host }) : t("action.dialogText", { text: String(args.text), host });
    }
    case "browser_type":
      return t("action.type", { text: shown(args.text), ref: String(args.ref), host });
    case "browser_navigate":
      if (isHistoryStep(args.url)) return t(`action.${args.url as "back" | "forward" | "reload"}`, { host });
      return t("action.navigate", { url: String(args.url) });
    case "browser_hover":
      return t("action.hover", { ref: String(args.ref), host });
    case "browser_fill_form": {
      const fields = Array.isArray(args.fields) ? (args.fields as Record<string, unknown>[]) : [];
      const list = fields.map((f) => `${String(f?.ref)} = "${shown(f?.value ?? "")}"`).join("\n");
      return t("action.fill", { n: String(fields.length), host, list });
    }
    case "browser_evaluate":
      // The whole script: the user approves what they can read.
      return t("action.evaluate", { code: String(args.code), host });
    case "browser_set_viewport":
      return args.width === undefined ? t("action.viewportReset", { host }) : t("action.viewport", { size: `${args.width}×${args.height ?? 900}`, host });
    case "browser_responsive":
      return t("action.responsive", { widths: args.widths ? shown(args.widths) : RESPONSIVE_WIDTHS.join(", "), host });
    case "browser_emulate": {
      const list = Object.entries(args)
        .map(([k, v]) => `${k}=${shown(v)}`)
        .join(", ");
      return list ? t("action.emulate", { list, host }) : t("action.emulateReset", { host });
    }
    case "browser_press_key":
      return t("action.key", { key: args.modifiers ? `${args.modifiers}+${args.key}` : String(args.key), host });
    case "browser_scroll":
      return t("action.scroll", { host });
    case "browser_request":
      return t("action.request", { id: String(args.id), host });
    case "browser_mock": {
      if (!args.pattern) return t("action.mockReset", { host });
      const what = args.block === "true" ? t("action.mockBlock") : `${String(args.status ?? 200)}\n${shown(args.body ?? "")}`;
      return t("action.mock", { pattern: shown(args.pattern), what, host });
    }
    case "browser_storage":
      return t("action.storage", { kind: String(args.kind), host });
    case "browser_request_file":
      return t("action.requestFile", { ref: String(args.ref), host });
    case "browser_upload":
      return t("action.upload", { name: shown(args.name), content: shown(args.content), ref: String(args.ref), host });
    case "browser_tab_new":
      return t("action.tabNew", { url: String(args.url) });
    case "browser_tab_close":
      return t("action.tabClose", { tab: String(args.tabId), host });
    default:
      return t("action.other", { name, host });
  }
}
