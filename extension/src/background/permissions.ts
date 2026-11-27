import { t } from "../i18n";
import type { ToolKind } from "../../../shared/tools";

export type Mode = "readonly" | "ask" | "auto";

export interface PermissionState {
  mode: Mode;
  allowlist: string[];
}

export type Decision = { decision: "allow" } | { decision: "deny"; reason: string } | { decision: "ask"; canAlwaysAllow: boolean };

export const DEFAULT_PERMISSIONS: PermissionState = { mode: "ask", allowlist: [] };

export function hostOf(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

export function isBlockedUrl(url?: string): boolean {
  if (!url) return false;
  return (
    /^(chrome|chrome-extension|chrome-untrusted|edge|brave|devtools|view-source):/i.test(url) ||
    /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url)
  );
}

function isAllowlisted(host: string, allowlist: string[]): boolean {
  return allowlist.some((d) => host === d || host.endsWith(`.${d}`));
}

export function decide(state: PermissionState, kind: ToolKind, url: string | undefined): Decision {
  if (isBlockedUrl(url)) return { decision: "deny", reason: "Pagina protetta: Copilot non può operare su pagine interne del browser o sul Web Store." };
  if (kind === "read") return { decision: "allow" };
  if (state.mode === "readonly") return { decision: "deny", reason: "Modalità sola lettura: le azioni sono disattivate dall'utente." };
  const host = hostOf(url);
  if (state.mode === "auto") {
    if (host && isAllowlisted(host, state.allowlist)) return { decision: "allow" };
    return { decision: "ask", canAlwaysAllow: !!host };
  }
  return { decision: "ask", canAlwaysAllow: false };
}

export function addToAllowlist(state: PermissionState, host: string): PermissionState {
  return state.allowlist.includes(host) ? state : { ...state, allowlist: [...state.allowlist, host] };
}

export function describeAction(name: string, args: Record<string, unknown>, url: string | undefined): string {
  const host = hostOf(url) ?? "browser";
  switch (name) {
    case "browser_click":
      return t("action.click", { ref: String(args.ref), host });
    case "browser_type":
      return t("action.type", { text: String(args.text).slice(0, 60), ref: String(args.ref), host });
    case "browser_navigate":
      return t("action.navigate", { url: String(args.url) });
    case "browser_evaluate":
      // The whole script: the user approves what they can read.
      return t("action.evaluate", { code: String(args.code), host });
    case "browser_set_viewport":
      return args.width === undefined ? t("action.viewportReset", { host }) : t("action.viewport", { size: `${args.width}×${args.height ?? 900}`, host });
    case "browser_press_key":
      return t("action.key", { key: String(args.key), host });
    case "browser_scroll":
      return t("action.scroll", { host });
    case "browser_tab_new":
      return t("action.tabNew", { url: String(args.url) });
    case "browser_tab_close":
      return t("action.tabClose", { tab: String(args.tabId), host });
    default:
      return t("action.other", { name, host });
  }
}
