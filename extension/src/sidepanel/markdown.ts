import { highlight } from "./highlight";

// Minimal, XSS-safe markdown: builds DOM nodes, untrusted text only ever lands in text nodes.
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^\s)]+)\)|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|(?<!\w)_([^_\s][^_\n]*?)_(?!\w)/g;

/** Only http and https addresses may become links. */
function isWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** Appends plain text, turning newlines into line breaks. */
function appendText(parent: Node, text: string): void {
  text.split("\n").forEach((line, i) => {
    if (i > 0) parent.appendChild(document.createElement("br"));
    if (line) parent.appendChild(document.createTextNode(line));
  });
}

/** Appends text with its inline markdown (code, bold, italics, links), building DOM nodes only. */
function appendInline(parent: Node, text: string): void {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const [whole, code, bold, label, href, em1, em2] = m;
    if (label !== undefined && !isWebUrl(href)) continue;
    appendText(parent, text.slice(last, m.index));
    last = m.index + whole.length;
    if (code !== undefined) {
      const el = document.createElement("code");
      el.textContent = code;
      parent.appendChild(el);
    } else if (em1 !== undefined || em2 !== undefined) {
      const el = document.createElement("em");
      appendText(el, em1 ?? em2);
      parent.appendChild(el);
    } else if (bold !== undefined) {
      const el = document.createElement("strong");
      appendInline(el, bold);
      parent.appendChild(el);
    } else {
      const a = document.createElement("a");
      a.setAttribute("href", href);
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = label;
      parent.appendChild(a);
    }
  }
  appendText(parent, text.slice(last));
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;

const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** The cells of one markdown table row. */
const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

/** Whether a markdown table begins at this line. */
const startsTable = (lines: string[], i: number): boolean =>
  lines[i].includes("|") && lines[i + 1] !== undefined && lines[i + 1].includes("|") && TABLE_RULE.test(lines[i + 1]);

/** Appends the table starting at `lines[i]`; returns the index of the first line after it. */
function appendTable(parent: Node, lines: string[], i: number): number {
  const head = cells(lines[i]);
  const align = cells(lines[i + 1]).map((c) => (c.endsWith(":") ? (c.startsWith(":") ? "center" : "right") : ""));
  const table = document.createElement("table");
  /** Appends one row to the table. */
  const row = (section: HTMLElement, tag: "th" | "td", values: string[]) => {
    const tr = section.appendChild(document.createElement("tr"));
    head.forEach((_, c) => {
      const cell = tr.appendChild(document.createElement(tag));
      if (align[c]) cell.style.textAlign = align[c];
      appendInline(cell, values[c] ?? "");
    });
  };
  row(table.appendChild(document.createElement("thead")), "th", head);
  const body = table.appendChild(document.createElement("tbody"));
  for (i += 2; i < lines.length && lines[i].includes("|"); i++) row(body, "td", cells(lines[i]));
  const wrap = document.createElement("div");
  wrap.className = "table-wrap";
  wrap.appendChild(table);
  parent.appendChild(wrap);
  return i;
}

/** The kind of list a line belongs to, if any. */
function listKind(line: string): "ul" | "ol" | null {
  return BULLET.test(line) ? "ul" : NUMBERED.test(line) ? "ol" : null;
}

/** Headings, lists and quotes; runs of other lines keep the inline rendering with line breaks. */
function appendBlocks(parent: Node, text: string): void {
  const lines = text.split("\n");
  let plain: string[] = [];
  /** Writes out the plain lines collected so far. */
  const flush = () => {
    if (plain.length) appendInline(parent, plain.join("\n"));
    plain = [];
  };
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const heading = HEADING.exec(line);
    const kind = listKind(line);
    if (startsTable(lines, i)) {
      flush();
      i = appendTable(parent, lines, i);
    } else if (heading) {
      flush();
      const h = document.createElement(heading[1].length <= 2 ? "h3" : "h4");
      appendInline(h, heading[2]);
      parent.appendChild(h);
      i++;
    } else if (kind) {
      flush();
      const list = document.createElement(kind);
      const first = NUMBERED.exec(line);
      if (first && first[1] !== "1") list.setAttribute("start", first[1]);
      while (i < lines.length) {
        if (listKind(lines[i]) === kind) {
          const li = document.createElement("li");
          appendInline(li, kind === "ul" ? BULLET.exec(lines[i])![1] : NUMBERED.exec(lines[i])![2]);
          list.appendChild(li);
          i++;
          continue;
        }
        // Blank lines between items of the same list do not end it.
        let j = i;
        while (j < lines.length && !lines[j].trim()) j++;
        if (j > i && j < lines.length && listKind(lines[j]) === kind) i = j;
        else break;
      }
      parent.appendChild(list);
    } else if (QUOTE.test(line)) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) quote.push(QUOTE.exec(lines[i++])![1]);
      const bq = document.createElement("blockquote");
      appendInline(bq, quote.join("\n"));
      parent.appendChild(bq);
    } else {
      plain.push(line);
      i++;
    }
  }
  flush();
}

/** Renders text, `code`, **bold**, *italic*, http(s) links, headings, lists, quotes, tables and ``` fences (an unclosed fence is rendered while streaming). */
export function renderMarkdown(src: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  src.split("```").forEach((part, i) => {
    if (i % 2 === 0) {
      appendBlocks(frag, part);
      return;
    }
    const nl = part.indexOf("\n");
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    highlight(code, (nl >= 0 ? part.slice(nl + 1) : part).replace(/\n$/, ""), nl >= 0 ? part.slice(0, nl).trim() : "");
    pre.appendChild(code);
    frag.appendChild(pre);
  });
  return frag;
}
