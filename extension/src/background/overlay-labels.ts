import { t } from "../i18n";

export interface OverlayView {
  label: string;
  ref: string | null;
  click: boolean;
}

function refOf(args: Record<string, unknown>): string | null {
  return typeof args.ref === "string" && /^e\d+$/.test(args.ref) ? args.ref : null;
}

/** What the in-page overlay shows for a tool call; null = no overlay (tab-level tools, screenshots). */
export function overlayView(name: string, args: Record<string, unknown>): OverlayView | null {
  switch (name) {
    case "browser_click":
      return { label: t("overlay.click"), ref: refOf(args), click: true };
    case "browser_type":
      return { label: t("overlay.type"), ref: refOf(args), click: true };
    case "browser_scroll": {
      const ref = refOf(args);
      if (ref) return { label: t("overlay.scroll"), ref, click: false };
      return { label: t(args.direction === "up" ? "overlay.scrollUp" : "overlay.scrollDown"), ref: null, click: false };
    }
    case "browser_press_key":
      return { label: t("overlay.key", { key: String(args.key) }), ref: null, click: false };
    case "browser_navigate":
      return {
        label: args.url === "back" ? t("overlay.back") : args.url === "forward" ? t("overlay.forward") : t("overlay.navigate"),
        ref: null,
        click: false,
      };
    case "browser_read_page":
    case "browser_get_page_text":
      return { label: t("overlay.read"), ref: null, click: false };
    case "browser_find":
      return { label: t("overlay.find"), ref: null, click: false };
    case "browser_evaluate":
      return { label: t("overlay.evaluate"), ref: null, click: false };
    case "browser_set_viewport":
      return { label: t("overlay.viewport"), ref: null, click: false };
    case "browser_console":
      return { label: t("overlay.console"), ref: null, click: false };
    case "browser_network":
      return { label: t("overlay.network"), ref: null, click: false };
    default:
      return null;
  }
}
