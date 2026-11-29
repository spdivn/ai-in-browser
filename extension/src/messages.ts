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

export type SwToPanel =
  | { type: "hub"; msg: HubToExt }
  /** `retryMs`: when the service worker will try to start the host again. */
  | { type: "hub.disconnected"; message: string; retryMs?: number }
  /** The host was installed from another version (`host` null: a host too old to report it). */
  | { type: "host.mismatch"; host: string | null; ext: string }
  | { type: "user.prompt"; text: string; images?: ImageData[] }
  | { type: "confirm"; id: string; description: string; canAlwaysAllow: boolean; canAllowTurn?: boolean }
  | { type: "permission"; id: string; requestId: number; title: string; options: PermissionOption[] }
  | { type: "question"; id: string; requestId: number; question: Question }
  | { type: "request.resolved"; id: string }
  | { type: "tool.activity"; name: string; status: "running" | "done" | "denied" | "error"; detail?: string; step?: string }
  | { type: "page.context.result"; context?: PageContext; error?: string }
  | { type: "composer.insert"; text: string }
  /** A context menu action: send `prompt` (with the quoted text and the tab's content) as soon as possible. */
  | { type: "composer.run"; prompt: string; selection?: Selection; tab?: { id: number; title: string } }
  | { type: "selection.add"; selection: Selection }
  | { type: "notice"; text: string }
  | { type: "pick.result"; element?: PickedElement; error?: string };

export type PanelToSw =
  | { type: "hub"; msg: Extract<ExtToHub, { type: "session.start" | "model.set" | "prompt" | "cancel" }> }
  | { type: "confirm.reply"; id: string; choice: ConfirmChoice }
  | { type: "permission.reply"; id: string; requestId: number; optionId: string | null }
  | { type: "question.reply"; id: string; answer: QuestionAnswer }
  /** Of the target tab, or of `tabId`. */
  | { type: "page.context"; tabId?: number }
  /** Let the user pick an element on the active tab. */
  | { type: "pick" }
  | { type: "chat.title"; title: string }
  | { type: "hub.retry" }
  /** The panel's reduced-motion preference: the toolbar icon only animates without it. */
  | { type: "motion"; reduce: boolean };
