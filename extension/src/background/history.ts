import type { SwToPanel } from "../messages";

/** The text of a message when it is a piece of Copilot's answer. */
const chunkText = (m: SwToPanel | undefined): string | undefined => {
  if (m?.type !== "hub" || m.msg.type !== "session.update" || m.msg.update.sessionUpdate !== "agent_message_chunk") return undefined;
  const content = m.msg.update.content as { type?: string; text?: string } | undefined;
  return content?.type === "text" ? (content.text ?? "") : undefined;
};

/**
 * Adds `m` to the transcript replayed to panels that open later. A streamed answer is one entry, not one per chunk:
 * a long answer would otherwise push its own beginning (and the prompt) out of the size limit.
 */
export function appendHistory(history: SwToPanel[], m: SwToPanel, limit: number): void {
  const previous = chunkText(history.at(-1));
  const next = chunkText(m);
  if (previous !== undefined && next !== undefined) {
    history[history.length - 1] = {
      type: "hub",
      msg: { type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: previous + next } } },
    };
    return;
  }
  history.push(m);
  if (history.length > limit) history.shift();
}
