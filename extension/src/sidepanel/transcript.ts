/** The chat shown in the panel as markdown: the user's messages and Copilot's answers, without tool steps. */
export function transcript(messages: ParentNode, title: string, you: string): string {
  const parts = [`# ${title}`];
  for (const el of messages.querySelectorAll<HTMLElement>(".msg.user, .msg.agent")) {
    if (el.classList.contains("agent")) parts.push(`## Copilot\n\n${el.dataset.source ?? ""}`);
    else {
      const images = el.querySelectorAll(".msg-images > *").length;
      const text = el.querySelector(".msg-text")?.textContent ?? "";
      parts.push(`## ${you}\n\n${[text, "🖼️ ".repeat(images).trim()].filter(Boolean).join("\n\n")}`);
    }
  }
  return `${parts.join("\n\n")}\n`;
}
