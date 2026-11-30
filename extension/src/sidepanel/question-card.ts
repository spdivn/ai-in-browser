import type { AnswerValue, Question, QuestionAnswer, QuestionField } from "../../../shared/questions";
import { t } from "../i18n";

/** Creates an element with a class and text. */
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", content = "") => {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = content;
  return node;
};

/** A button that runs `onClick`, or submits the form when there is none. */
function button(label: string, className: string, onClick?: () => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = onClick ? "button" : "submit";
  if (onClick) b.onclick = onClick;
  return b;
}

/** The control of one field, and how to read it (undefined: left empty). */
function control(field: QuestionField, id: string): { node: HTMLElement; read: () => AnswerValue | undefined } {
  const box = el("fieldset", "question-field");
  box.append(el("legend", "", field.label));
  if (field.description) box.append(el("small", "", field.description));
  if (field.type === "choice" || field.type === "multi") {
    const preset = ([] as unknown[]).concat(field.default ?? []).map(String);
    const inputs = field.options!.map((o) => {
      const input = el("input");
      input.type = field.type === "multi" ? "checkbox" : "radio";
      input.name = `${id}-${field.name}`;
      input.value = o.value;
      input.checked = preset.includes(o.value);
      input.required = field.required && field.type === "choice";
      const label = el("label", "question-option");
      label.append(input, el("span", "", o.label));
      box.append(label);
      return input;
    });
    return {
      node: box,
      read: () => {
        const checked = inputs.filter((i) => i.checked).map((i) => i.value);
        return field.type === "multi" ? (checked.length ? checked : undefined) : checked[0];
      },
    };
  }
  const input = el("input");
  input.setAttribute("aria-label", field.label);
  if (field.type === "boolean") {
    input.type = "checkbox";
    input.checked = field.default === true;
    box.append(input);
    return { node: box, read: () => input.checked };
  }
  const numeric = field.type !== "text";
  input.type = numeric ? "number" : (field.format ?? "text");
  if (field.type === "number") input.step = "any";
  input.value = field.default === undefined ? "" : String(field.default);
  input.required = field.required;
  box.append(input);
  return { node: box, read: () => (input.value === "" ? undefined : numeric ? Number(input.value) : input.value) };
}

/** What the user answered, in words, to leave in the chat. */
export function answerText(question: Question, answer: QuestionAnswer): string {
  if (answer.action !== "accept") return t("question.skipped");
  return question.fields
    .flatMap((f) => {
      const value = answer.content?.[f.name];
      if (value === undefined) return [];
      /** The label of a chosen value. */
      const label = (v: string) => f.options?.find((o) => o.value === v)?.label ?? v;
      const shown =
        typeof value === "boolean"
          ? t(value ? "yes" : "no")
          : ([] as unknown[])
              .concat(value)
              .map((v) => label(String(v)))
              .join(", ");
      return [question.fields.length > 1 ? `${f.label}: ${shown}` : shown];
    })
    .join(" · ");
}

/**
 * A card asking Copilot's question. A single choice or yes/no is answered with one click; anything else is a form.
 */
export function questionCard(id: string, question: Question, onAnswer: (answer: QuestionAnswer) => void): HTMLElement {
  const card = el("div", "card question");
  const form = el("form");
  const buttons = el("div", "buttons");
  /** Answers the question with these values. */
  const accept = (content: Record<string, AnswerValue>) => onAnswer({ action: "accept", content });
  const [only] = question.fields;
  const instant = question.fields.length === 1 && (only!.type === "choice" || only!.type === "boolean");

  card.append(el("div", "text", `❓ ${question.message}`), form);
  if (instant) {
    const options =
      only!.type === "boolean"
        ? [
            { value: "true", label: t("yes") },
            { value: "false", label: t("no") },
          ]
        : only!.options!;
    const list = el("div", "question-options");
    list.append(
      ...options.map((o) => button(o.label, "question-choice", () => accept({ [only!.name]: only!.type === "boolean" ? o.value === "true" : o.value }))),
    );
    form.append(list);
  } else {
    const controls = question.fields.map((f) => ({ field: f, ...control(f, id) }));
    form.append(...controls.map((c) => c.node));
    buttons.append(button(t("question.send"), "question-send"));
    form.onsubmit = (e) => {
      e.preventDefault();
      const content: Record<string, AnswerValue> = {};
      for (const { field, node, read } of controls) {
        const value = read();
        // The browser's own validation covers inputs and radios, not a group of checkboxes.
        const missing = field.required && value === undefined;
        node.toggleAttribute("data-missing", missing);
        if (missing) return;
        if (value !== undefined) content[field.name] = value;
      }
      accept(content);
    };
  }
  buttons.append(button(t("question.skip"), "question-skip", () => onAnswer({ action: "decline" })));
  form.append(buttons);
  return card;
}
