/** A conversation started from the side panel; Copilot keeps the content, we keep the list. */
export interface ChatEntry {
  id: string;
  title: string;
  updatedAt: number;
}

export const MAX_CHATS = 50;
const TITLE_MAX = 80;

function titleOf(prompt: string): string {
  const line = prompt.trim().split("\n")[0]!.trim() || "Chat";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

/** Records activity on chat `id`: new chats are titled after their first prompt; newest first. */
export function recordChat(list: ChatEntry[], id: string, prompt: string, now: number): ChatEntry[] {
  const existing = list.find((c) => c.id === id);
  const entry = { id, title: existing?.title ?? titleOf(prompt), updatedAt: now };
  return [entry, ...list.filter((c) => c.id !== id)].slice(0, MAX_CHATS);
}
