import type { SessionUpdate } from "../../../shared/protocol";

export type UpdateView =
  | { kind: "agent-text"; text: string }
  | { kind: "tool"; id: string; title?: string; status?: string }
  | { kind: "plan"; entries: { content: string; status: string }[] }
  | { kind: "notice"; text: string }
  | null;

export function describeUpdate(u: SessionUpdate): UpdateView {
  const content = u.content as { type?: string; text?: string } | undefined;
  switch (u.sessionUpdate) {
    case "agent_message_chunk":
      return content?.type === "text" ? { kind: "agent-text", text: content.text ?? "" } : null;
    case "tool_call":
    case "tool_call_update":
      return { kind: "tool", id: String(u.toolCallId), title: u.title as string | undefined, status: u.status as string | undefined };
    case "plan":
      return { kind: "plan", entries: ((u.entries as { content: unknown; status: unknown }[]) ?? []).map((e) => ({ content: String(e.content), status: String(e.status) })) };
    case "notice":
      return { kind: "notice", text: String(u.text) };
    default:
      return null;
  }
}
