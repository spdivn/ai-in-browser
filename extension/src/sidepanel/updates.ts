import type { SessionUpdate } from "../../../shared/protocol";

/** Starts the page text attached to a prompt; resumed chats replay it, the panel hides it. */
export const PAGE_MARKER = "Pagina corrente del browser (già letta, non serve rileggerla):";

/** The user's own words from a (replayed) prompt, without the attached page. */
export function stripPage(text: string): string {
  const i = text.indexOf(PAGE_MARKER);
  return (i < 0 ? text : text.slice(0, i)).trimEnd();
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
