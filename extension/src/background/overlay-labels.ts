export interface OverlayView {
  label: string;
  ref: string | null;
  click: boolean;
}

const SCROLL: Record<string, string> = { up: "su", down: "giù" };

function refOf(args: Record<string, unknown>): string | null {
  return typeof args.ref === "string" && /^e\d+$/.test(args.ref) ? args.ref : null;
}

/** What the in-page overlay shows for a tool call; null = no overlay (tab-level tools, screenshots). */
export function overlayView(name: string, args: Record<string, unknown>): OverlayView | null {
  switch (name) {
    case "browser_click":
      return { label: "Clic", ref: refOf(args), click: true };
    case "browser_type":
      return { label: "Digitazione", ref: refOf(args), click: true };
    case "browser_scroll": {
      const ref = refOf(args);
      if (ref) return { label: "Scorrimento", ref, click: false };
      return { label: `Scorrimento ${SCROLL[String(args.direction)] ?? "giù"}`, ref: null, click: false };
    }
    case "browser_press_key":
      return { label: `Tasto ${String(args.key)}`, ref: null, click: false };
    case "browser_navigate":
      return { label: args.url === "back" ? "Indietro" : args.url === "forward" ? "Avanti" : "Navigazione", ref: null, click: false };
    case "browser_read_page":
    case "browser_get_page_text":
      return { label: "Lettura della pagina", ref: null, click: false };
    case "browser_find":
      return { label: `Ricerca: ${String(args.query).slice(0, 40)}`, ref: null, click: false };
    default:
      return null;
  }
}
