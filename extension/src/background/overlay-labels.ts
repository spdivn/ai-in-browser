import { t } from "../i18n";

export interface OverlayView {
  label: string;
  ref: string | null;
  click: boolean;
  /** The tool sends real mouse input: nothing of ours may be clickable on top of the page. */
  trusted?: true;
}

/** The ref of a call, when it points into the top page. */
function refOf(args: Record<string, unknown>): string | null {
  return typeof args.ref === "string" && /^e\d+$/.test(args.ref) ? args.ref : null;
}

/** What the in-page overlay shows for a tool call; null = no overlay (tab-level tools, screenshots). */
export function overlayView(name: string, args: Record<string, unknown>): OverlayView | null {
  const view = labelled(name, args);
  const trusted = name === "browser_hover" || name === "browser_drag" || (name === "browser_click" && (args.button ?? "left") !== "left");
  return view && trusted ? { ...view, trusted } : view;
}

/** The text and target the on-page overlay shows for a tool call. */
function labelled(name: string, args: Record<string, unknown>): OverlayView | null {
  switch (name) {
    case "browser_click":
      return { label: t("overlay.click"), ref: refOf(args), click: true };
    case "browser_type":
      return { label: t("overlay.type"), ref: refOf(args), click: true };
    case "browser_drag":
      return { label: t("overlay.drag"), ref: refOf(args), click: true };
    case "browser_hover":
      return { label: t("overlay.hover"), ref: refOf(args), click: false };
    case "browser_fill_form": {
      const [first] = Array.isArray(args.fields) ? (args.fields as Record<string, unknown>[]) : [];
      return { label: t("overlay.fill"), ref: first ? refOf(first) : null, click: true };
    }
    case "browser_assert":
      return { label: t("overlay.assert"), ref: null, click: false };
    case "browser_wait_for":
      return { label: t("overlay.wait"), ref: null, click: false };
    case "browser_scroll": {
      const ref = refOf(args);
      if (ref) return { label: t("overlay.scroll"), ref, click: false };
      const up = args.direction === "up" || args.direction === "top";
      const side = args.direction === "left" || args.direction === "right";
      return { label: t(side ? "overlay.scroll" : up ? "overlay.scrollUp" : "overlay.scrollDown"), ref: null, click: false };
    }
    case "browser_press_key":
      return { label: t("overlay.key", { key: args.modifiers ? `${args.modifiers}+${args.key}` : String(args.key) }), ref: null, click: false };
    case "browser_navigate":
      return {
        label: t(
          args.url === "back" ? "overlay.back" : args.url === "forward" ? "overlay.forward" : args.url === "reload" ? "overlay.reload" : "overlay.navigate",
        ),
        ref: null,
        click: false,
      };
    case "browser_read_page":
    case "browser_get_page_text":
    case "browser_get_links":
    case "browser_get_tables":
      return { label: t("overlay.read"), ref: null, click: false };
    case "browser_find":
      return { label: t("overlay.find"), ref: null, click: false };
    case "browser_evaluate":
      return { label: t("overlay.evaluate"), ref: null, click: false };
    case "browser_set_viewport":
      return { label: t("overlay.viewport"), ref: null, click: false };
    case "browser_emulate":
      return { label: t("overlay.emulate"), ref: null, click: false };
    case "browser_request":
      return { label: t("overlay.network"), ref: null, click: false };
    case "browser_mock":
      return { label: t("overlay.mock"), ref: null, click: false };
    case "browser_accessibility":
      return { label: t("overlay.audit"), ref: null, click: false };
    case "browser_styles":
      return { label: t("overlay.styles"), ref: refOf(args), click: false };
    case "browser_storage":
      return { label: t("overlay.storage"), ref: null, click: false };
    case "browser_request_file":
      return { label: t("overlay.upload"), ref: refOf(args), click: false };
    case "browser_upload":
      return { label: t("overlay.upload"), ref: refOf(args), click: false };
    case "browser_audit":
      return { label: t("overlay.audit"), ref: null, click: false };
    case "browser_performance":
      return { label: t("overlay.performance"), ref: null, click: false };
    case "browser_console":
      return { label: t("overlay.console"), ref: null, click: false };
    case "browser_network":
      return { label: t("overlay.network"), ref: null, click: false };
    default:
      return null;
  }
}
