import { t } from "../i18n";

const UNDO_MS = 6000;
let toast: HTMLElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

/** "Done — Undo" for a few seconds, inside `host` (a popover keeps it in the top layer). */
export function undoToast(host: HTMLElement, text: string, undo: () => void): void {
  clearTimeout(timer);
  toast?.remove();
  const el = document.createElement("div");
  el.className = "toast";
  el.setAttribute("role", "status");
  const label = document.createElement("span");
  label.textContent = text;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = t("undo");
  button.onclick = () => {
    el.remove();
    undo();
  };
  el.append(label, button);
  host.append(el);
  toast = el;
  timer = setTimeout(() => el.remove(), UNDO_MS);
}

/** Says under the field's form why it was refused; an empty message clears it. */
export function fieldError(input: HTMLElement, message: string): void {
  const id = `${input.id}-error`;
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("p");
    el.id = id;
    el.className = "form-error";
    el.setAttribute("role", "alert");
    (input.closest("form") ?? input).after(el);
  }
  el.textContent = message;
  el.hidden = !message;
  input.setAttribute("aria-invalid", String(!!message));
  if (message) input.setAttribute("aria-describedby", id);
  else input.removeAttribute("aria-describedby");
}
