import { t, type Key } from "../i18n";
import { PRESETS } from "./theme";

/** The theme choices, as radio swatches (quick settings and settings page). */
export function renderSwatches(themesEl: HTMLElement): void {
  const swatch = (value: string, name: string, background: string) => {
    const label = document.createElement("label");
    label.title = name;
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "theme";
    input.value = value;
    input.setAttribute("aria-label", name);
    const span = document.createElement("span");
    span.style.background = background;
    label.append(input, span);
    return label;
  };
  themesEl.replaceChildren(
    ...Object.entries(PRESETS).map(([id, p]) => swatch(id, t(`theme.${id}` as Key), `linear-gradient(135deg, ${p.from}, ${p.to})`)),
    swatch("custom", t("theme.custom"), "conic-gradient(#f03e3e, #fab005, #40c057, #228be6, #be4bdb, #f03e3e)"),
  );
}
