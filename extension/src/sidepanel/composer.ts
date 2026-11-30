export const MAX_HISTORY = 50;
const MAX_QUOTE = 10_000;

/** Appends a sent prompt to the recall history, skipping blanks and consecutive duplicates. */
export function pushHistory(list: readonly string[], text: string): string[] {
  const value = text.trim();
  if (!value || list.at(-1) === value) return [...list];
  return [...list, value].slice(-MAX_HISTORY);
}

/** Turns selected page text into a markdown quote, cut to a sane size. */
export function quote(text: string): string {
  let body = text.trim().replace(/\r\n?/g, "\n");
  if (body.length > MAX_QUOTE) body = `${body.slice(0, MAX_QUOTE)}…`;
  return body
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

/** The `@word` being typed right before the caret: it picks a tab to attach. */
export function mentionAt(value: string, caret: number): { start: number; query: string } | undefined {
  const m = /(^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
  return m ? { start: m.index + m[1]!.length, query: m[2]! } : undefined;
}
