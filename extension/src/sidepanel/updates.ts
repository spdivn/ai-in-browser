import type { SessionUpdate } from "../../../shared/protocol";

/** Starts the page text attached to a prompt; resumed chats replay it, the panel hides it. */
export const PAGE_MARKER = "Pagina corrente del browser (già letta, non serve rileggerla):";

/** Starts the request for a chat title, sent with the first prompt of a chat; the panel hides it too. */
export const TITLE_MARKER = "[Nota dell'interfaccia, non citarla:";
export const TITLE_REQUEST = `${TITLE_MARKER} inizia la risposta con <title>titolo di 2-5 parole per questa chat, nella lingua dell'utente</title> e poi rispondi normalmente.]`;

/** The user's own words from a (replayed) prompt, without the attached page or the title request. */
export function stripPage(text: string): string {
  const cuts = [PAGE_MARKER, TITLE_MARKER].map((m) => text.indexOf(m)).filter((i) => i >= 0);
  return (cuts.length ? text.slice(0, Math.min(...cuts)) : text).trimEnd();
}

const OPEN = "<title>";
const CLOSE = "</title>";
/** A title tag still open after this many characters is not a title. */
const MAX_TITLE_TAG = 200;

/** Splits the leading <title>…</title> off an answer; pending while it may still be streaming in. */
export function splitTitle(text: string): { pending: boolean; title?: string; body: string } {
  const t = text.trimStart();
  if (t.length < OPEN.length) return OPEN.startsWith(t) ? { pending: true, body: "" } : { pending: false, body: text };
  if (!t.startsWith(OPEN)) return { pending: false, body: text };
  const end = t.indexOf(CLOSE);
  if (end < 0) return t.length > MAX_TITLE_TAG ? { pending: false, body: text } : { pending: true, body: "" };
  return { pending: false, title: t.slice(OPEN.length, end).trim(), body: t.slice(end + CLOSE.length).trimStart() };
}

export type UpdateView =
  | { kind: "agent-text"; text: string }
  | { kind: "user-text"; text: string }
  /** data is missing when the image was too big to replay. */
  | { kind: "user-image"; mimeType: string; data?: string }
  | { kind: "tool"; id: string; title?: string; status?: string }
  | { kind: "plan"; entries: { content: string; status: string }[] }
  | { kind: "notice"; text: string }
  | null;

export function describeUpdate(u: SessionUpdate): UpdateView {
  const content = u.content as { type?: string; text?: string; mimeType?: string; data?: string } | undefined;
  switch (u.sessionUpdate) {
    case "agent_message_chunk":
      return content?.type === "text" ? { kind: "agent-text", text: content.text ?? "" } : null;
    case "user_message_chunk":
      if (content?.type === "image") return { kind: "user-image", mimeType: String(content.mimeType), data: content.data };
      return content?.type === "text" ? { kind: "user-text", text: content.text ?? "" } : null;
    case "tool_call":
    case "tool_call_update":
    {
      // Copilot's titles expose file paths and internal tool names: show a friendly phrase instead.
      const id = String(u.toolCallId);
      const named = u.sessionUpdate === "tool_call" || u.kind !== undefined;
      return { kind: "tool", id, title: named ? friendlyToolLabel(id, u.kind as string | undefined) : undefined, status: u.status as string | undefined };
    }
    case "plan":
      return { kind: "plan", entries: ((u.entries as { content: unknown; status: unknown }[]) ?? []).map((e) => ({ content: String(e.content), status: String(e.status) })) };
    case "notice":
      return { kind: "notice", text: String(u.text) };
    default:
      return null;
  }
}

const PHRASES: Record<string, string[]> = {
  read: ["Leggo con attenzione…", "Do un'occhiata ai contenuti…", "Sfoglio le informazioni…", "Studio i dettagli…"],
  search: ["Cerco gli strumenti giusti…", "Frugo tra le idee…", "Vado a caccia di indizi…"],
  fetch: ["Recupero informazioni…", "Raccolgo i dati…"],
  execute: ["Faccio girare gli ingranaggi…", "Elaboro…", "Ci lavoro su…"],
  edit: ["Prendo appunti…", "Sistemo le idee…"],
  other: ["Ci rifletto un attimo…", "Metto insieme i pezzi…", "Riordino le idee…", "Faccio due conti…", "Consulto l'oracolo…", "Scaldo i neuroni…"],
};

/** A friendly, stable-per-call phrase for a tool call; never reveals paths or tool names. */
export function friendlyToolLabel(id: string, kind?: string): string {
  const list = PHRASES[kind ?? ""] ?? PHRASES.other!;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length]!;
}
