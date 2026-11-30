export interface SavedPrompt {
  name: string;
  text: string;
}

export const MAX_SAVED_PROMPTS = 50;
const NAME = /^[\p{L}\p{N}_-]{1,30}$/u;

/** Whether a saved prompt's name can be used as a slash command. */
export const isValidName = (name: string) => NAME.test(name);

/** Adds a prompt, replacing one with the same name. */
export function savePrompt(list: readonly SavedPrompt[], name: string, text: string): SavedPrompt[] {
  return [...list.filter((p) => p.name !== name), { name, text }].slice(-MAX_SAVED_PROMPTS);
}

/** `/name rest` becomes the saved text, with `rest` after an empty line; anything else is returned as is. */
export function expandSlash(input: string, list: readonly SavedPrompt[]): string {
  const m = /^\/([\p{L}\p{N}_-]+)(?:\s+([\s\S]*))?$/u.exec(input);
  const saved = m && list.find((p) => p.name === m[1]);
  if (!saved) return input;
  const rest = m[2]?.trim();
  return rest ? `${saved.text}\n\n${rest}` : saved.text;
}

const PAGE_VARIABLE = /\{\{(url|title|selection)\}\}/;

/** Whether the text needs the page: {{url}}, {{title}} or {{selection}}. */
export const needsPage = (text: string) => PAGE_VARIABLE.test(text);

/** Replaces {{url}}, {{title}}, {{selection}} and {{date}}; other braces stay as written. */
export function fillVariables(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{(url|title|selection|date)\}\}/g, (whole, name: string) => values[name] ?? whole);
}
