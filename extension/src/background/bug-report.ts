import { t } from "../i18n";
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
    `## ${t("bg.bug.what")}`,
    `_${t("bg.bug.describe")}_`,
    "",
    `## ${t("bg.bug.environment")}`,
    `- URL: ${d.url}`,
    `- ${t("bg.bug.date")}: ${d.at.toISOString()}`,
    ...(d.viewport ? [`- ${t("bg.bug.window")}: ${d.viewport}`] : []),
    `- Browser: ${d.userAgent}`,
    "",
    `## ${t("bg.bug.steps")}`,
    ...(d.steps ? ["```ts", d.steps.trimEnd(), "```"] : [t("bg.bug.noSteps")]),
    "",
    "## Console",
    ...block(d.console.slice(-100), t("bg.bug.noConsole")),
    "",
    `## ${t("bg.bug.network")}`,
    ...block(d.network.slice(-100), t("bg.bug.noNetwork")),
    "",
    `## ${t("bg.bug.screenshot")}`,
    d.screenshot ? `![${t("bg.bug.screenshotAlt")}](${d.screenshot})` : t("bg.bug.noScreenshot"),
    "",
  ].join("\n");
}
