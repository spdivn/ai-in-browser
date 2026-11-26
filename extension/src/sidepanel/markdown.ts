// Minimal, XSS-safe markdown: builds DOM nodes, untrusted text only ever lands in text nodes.
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^\s)]+)\)/g;

function isWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function appendText(parent: Node, text: string): void {
  text.split("\n").forEach((line, i) => {
    if (i > 0) parent.appendChild(document.createElement("br"));
    if (line) parent.appendChild(document.createTextNode(line));
  });
}

function appendInline(parent: Node, text: string): void {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const [whole, code, bold, label, href] = m;
    if (label !== undefined && !isWebUrl(href)) continue;
    appendText(parent, text.slice(last, m.index));
    last = m.index + whole.length;
    if (code !== undefined) {
      const el = document.createElement("code");
      el.textContent = code;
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

/** Renders text, `code`, **bold**, http(s) links and ``` fences (an unclosed fence is rendered while streaming). */
export function renderMarkdown(src: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  src.split("```").forEach((part, i) => {
    if (i % 2 === 0) {
      appendInline(frag, part);
      return;
    }
    const nl = part.indexOf("\n");
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = (nl >= 0 ? part.slice(nl + 1) : part).replace(/\n$/, "");
    pre.appendChild(code);
    frag.appendChild(pre);
  });
  return frag;
}
