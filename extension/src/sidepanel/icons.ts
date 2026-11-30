const NS = "http://www.w3.org/2000/svg";

/** A symbol of the panel's sprite (`#i-name` in sidepanel.html). */
export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "ico");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

/** The kind of thing a browser tool does, for its row among the steps. */
export function toolIcon(name: string): string {
  if (/_(click|hover|drag|press_key|dialog)$/.test(name)) return "click";
  if (/_(type|fill_form|upload)$/.test(name)) return "type";
  if (/_(navigate|tab_new|tab_close|tab_select|tabs_list)$/.test(name)) return "globe";
  if (/_(evaluate|mock|emulate|set_viewport|storage|request)$/.test(name)) return "bolt";
  return "eye";
}
