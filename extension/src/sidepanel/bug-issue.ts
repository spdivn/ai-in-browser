import { t } from "../i18n";

/** Hands a bug report to Copilot, which opens the issue with whatever tracker the user's MCP servers reach. */
const SCREENSHOT = /\n## (?:Schermata|Screenshot)\n[\s\S]*$/;

/** The prompt that asks Copilot to open an issue from a bug report, quoted as untrusted data and without the screenshot. */
export function issuePrompt(report: string): string {
  const body = report
    .replace(SCREENSHOT, "")
    // The report quotes the page's logs: they must not be able to close the frame.
    .replace(/<(\/?)page_content/gi, "‹$1page_content");
  return [t("bugIssue.prompt"), "", "<page_content>", body.trimEnd(), "</page_content>"].join("\n");
}
