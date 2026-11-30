import type { CheckResult } from "./sidepanel/qa-suite";
import type { Question, QuestionAnswer } from "../../shared/questions";
import type { PickedElement } from "./background/picker-page";
import type { ExtToHub, HubToExt, ImageData, PermissionOption } from "../../shared/protocol";

export interface PageContext {
  url: string;
  title: string;
  text: string;
  selection?: string;
}

/** "turn": allow further actions on the same site until the panel's answer ends. */
export type ConfirmChoice = "allow" | "turn" | "always" | "deny";

/** Text the user selected on a page, attached to the next prompt. */
export interface Selection {
  text: string;
  title: string;
  url: string;
}

/** From the selection button (content script) to the service worker. */
export interface SelectionMessage {
  type: "selection";
  action: "add" | "explain";
  text: string;
}

/** The "Stop" button of the in-page overlay. */
export interface StopMessage {
  type: "stop";
}

/** The element a step acted on, to show it again. */
export interface StepTarget {
  tabId: number;
  ref: string;
}

/** A file the user picked, to put into a page's field. */
export interface PickedFile {
  name: string;
  mimeType: string;
  /** Base64. */
  data: string;
}

/** From error-relay.ts: the page threw. */
export interface PageErrorMessage {
  type: "page.error";
}

/** From the recording script injected in a page. */
export interface RecordedMessage {
  type: "recorded";
  line: string;
}
/** An iframe of a recorded tab loaded. */
export interface FrameLoadedMessage {
  type: "frame.loaded";
}

export type SwToPanel =
  | { type: "hub"; msg: HubToExt }
  /** `retryMs`: when the service worker will try to start the host again. */
  | { type: "hub.disconnected"; message: string; retryMs?: number }
  /** The host was installed from another version (`host` null: a host too old to report it). */
  | { type: "host.mismatch"; host: string | null; ext: string }
  | { type: "user.prompt"; text: string; images?: ImageData[] }
  | { type: "confirm"; id: string; description: string; canAlwaysAllow: boolean; canAllowTurn?: boolean; expiresAt?: number; preview?: string }
  | { type: "permission"; id: string; requestId: number; title: string; options: PermissionOption[]; detail?: string }
  | { type: "question"; id: string; requestId: number; question: Question }
  | { type: "request.resolved"; id: string }
  /** Copilot wants a file in a field: only the user chooses which. */
  | { type: "file.request"; id: string; description: string }
  | { type: "tool.activity"; name: string; status: "running" | "done" | "denied" | "error"; detail?: string; step?: string; target?: StepTarget }
  | { type: "page.context.result"; context?: PageContext; error?: string }
  | { type: "composer.insert"; text: string }
  /** A context menu action: send `prompt` (with the quoted text and the tab's content) as soon as possible. */
  | { type: "composer.run"; prompt: string; selection?: Selection; tab?: { id: number; title: string } }
  | { type: "selection.add"; selection: Selection }
  | { type: "notice"; text: string }
  /** The chat's browser steps as a Playwright spec; empty when there are none. */
  | { type: "recording"; code: string }
  /** Whether the user's own actions are being recorded. */
  | { type: "record.state"; on: boolean }
  | { type: "bug.report.result"; markdown?: string; error?: string }
  | { type: "har.result"; har?: string; error?: string }
  | { type: "suite.checked"; results: CheckResult[]; screenshot?: string }
  /** The suite's starting page is open, or why it is not. */
  | { type: "suite.started"; error?: string }
  /** What the active page offers, to suggest something to do with it. */
  | { type: "page.hints.result"; form: boolean; table: boolean }
  | { type: "pick.result"; element?: PickedElement; error?: string };

export type PanelToSw =
  | {
      type: "hub";
      msg: Extract<ExtToHub, { type: "session.start" | "model.set" | "effort.set" | "mode.set" | "sessions.list" | "agents.list" | "prompt" | "cancel" }>;
    }
  | { type: "confirm.reply"; id: string; choice: ConfirmChoice }
  | { type: "permission.reply"; id: string; requestId: number; optionId: string | null }
  | { type: "question.reply"; id: string; answer: QuestionAnswer }
  /** Of the target tab, or of `tabId`. */
  | { type: "page.context"; tabId?: number }
  /** Let the user pick an element on the active tab. */
  | { type: "pick" }
  | { type: "chat.title"; title: string }
  | { type: "hub.retry" }
  | { type: "recording.export" }
  | { type: "har.export" }
  /** The written checks of the QA case about to be sent: run when its answer ends. */
  | { type: "suite.checks"; checks: string[]; screenshot?: boolean }
  | { type: "suite.start"; url: string }
  | { type: "record.user"; on: boolean }
  | { type: "bug.report"; screenshot?: boolean }
  | { type: "file.reply"; id: string; file: PickedFile | null }
  | { type: "page.hints" }
  | { type: "highlight"; target: StepTarget }
  /** The panel's reduced-motion preference: the toolbar icon only animates without it. */
  | { type: "motion"; reduce: boolean };
