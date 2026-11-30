import { redactPersonal } from "./redact";

/** The markdown of "Segnala bug": what a developer needs to reproduce what is on screen. */
export interface BugData {
  url: string;
  title: string;
  at: Date;
  userAgent: string;
  viewport?: string;
  console: string[];
  network: string[];
  /** Playwright spec of the chat's browser steps; empty when there are none. */
  steps: string;
  screenshot?: string;
}

/** A fenced block of lines, or a placeholder when there are none. */
const block = (lines: string[], empty: string) => (lines.length ? ["```", ...lines.map((l) => l.replace(/```/g, "ˋˋˋ")), "```"] : [empty]);

/** Builds the report; everything read from the page loses personal data, the screenshot stays as taken. */
export function bugReport(data: BugData): string {
  const d: BugData = {
    ...data,
    url: redactPersonal(data.url),
    title: redactPersonal(data.title),
    console: data.console.map(redactPersonal),
    network: data.network.map(redactPersonal),
    steps: redactPersonal(data.steps),
  };
  return [
    `# Bug: ${d.title.replace(/\s+/g, " ") || d.url}`,
    "",
    "## Cosa succede",
    "_Descrivi qui il comportamento osservato e quello atteso._",
    "",
    "## Ambiente",
    `- URL: ${d.url}`,
    `- Data: ${d.at.toISOString()}`,
    ...(d.viewport ? [`- Finestra: ${d.viewport}`] : []),
    `- Browser: ${d.userAgent}`,
    "",
    "## Passi registrati",
    ...(d.steps ? ["```ts", d.steps.trimEnd(), "```"] : ["Nessun passo nel browser in questa chat."]),
    "",
    "## Console",
    ...block(d.console.slice(-100), "Nessun messaggio."),
    "",
    "## Rete",
    ...block(d.network.slice(-100), "Nessuna richiesta registrata (la registrazione parte con la prima lettura di console o rete)."),
    "",
    "## Schermata",
    d.screenshot ? `![schermata](${d.screenshot})` : "Non disponibile.",
    "",
  ].join("\n");
}
