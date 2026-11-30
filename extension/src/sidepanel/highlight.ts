// A small, generic highlighter: spans around comments, strings, numbers and keywords. Text only ever lands in text nodes.
const C_LIKE = "js jsx ts tsx javascript typescript java c cpp cs csharp go rust rs swift kotlin php css scss json jsonc".split(" ");
const HASH = "py python sh bash shell zsh yaml yml toml ruby rb dockerfile ini".split(" ");

const KEYWORDS = new Set(
  (
    "abstract and as async await break case catch class const continue def default defer del do done elif else enum except export extends " +
    "false False fi final finally fn for from func function if impl implements import in interface is lambda let match mut new nil None not " +
    "null or package pass pub public private protected raise return self static struct super switch then this throw trait true True try " +
    "type typeof undefined use var void while with yield"
  ).split(" "),
);

const STRING = `"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\``;
const NUMBER = "\\b(?:0x[\\da-fA-F]+|\\d+(?:\\.\\d+)?)\\b";
const WORD = "[A-Za-z_$][\\w$]*";
const MARKUP = /(<!--[\s\S]*?(?:-->|$))|("(?:[^"])*"|'(?:[^'])*')|(<\/?[A-Za-z][\w:-]*|\/?>)/g;
/** Longer blocks are left plain: highlighting runs again on every streamed chunk. */
const MAX_CODE = 20_000;

/** Finds the comments, strings and keywords of a code block. */
function tokens(code: string, lang: string): { at: number; text: string; kind: string }[] {
  if (["html", "xml", "svg", "vue"].includes(lang)) {
    return [...code.matchAll(MARKUP)].map((m) => ({ at: m.index, text: m[0], kind: m[1] ? "comment" : m[2] ? "string" : "keyword" }));
  }
  const comment = C_LIKE.includes(lang) ? "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)" : HASH.includes(lang) ? "#[^\\n]*" : lang === "sql" ? "--[^\\n]*" : null;
  if (comment === null) return [];
  const pattern = new RegExp(`(${comment})|(${STRING})|(${NUMBER})|(${WORD})`, "g");
  return [...code.matchAll(pattern)].flatMap((m) => {
    const kind = m[1] ? "comment" : m[2] ? "string" : m[3] ? "number" : KEYWORDS.has(lang === "sql" ? m[0].toLowerCase() : m[0]) ? "keyword" : "";
    return kind ? [{ at: m.index, text: m[0], kind }] : [];
  });
}

/** Fills `target` with `code`; its textContent stays exactly the code. */
export function highlight(target: HTMLElement, code: string, lang: string): void {
  const found = code.length > MAX_CODE ? [] : tokens(code, lang.toLowerCase());
  let last = 0;
  for (const { at, text, kind } of found) {
    target.append(code.slice(last, at));
    const span = document.createElement("span");
    span.className = `tok-${kind}`;
    span.textContent = text;
    target.append(span);
    last = at + text.length;
  }
  target.append(code.slice(last));
}
