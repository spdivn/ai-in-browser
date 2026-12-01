import type { CommandInfo } from "./commands";
import type { Lang } from "./lang";
import type { Question, QuestionAnswer } from "./questions";

export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export type ToolResult = { ok: true; content: ToolContent[] } | { ok: false; error: string };

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface ImageData {
  mimeType: string;
  /** Base64, without the data: URL prefix. */
  data: string;
}

export type PromptBlock =
  { type: "text"; text: string } | ({ type: "image" } & ImageData) | { type: "resource"; resource: { uri: string; mimeType: string; text: string } };

export interface SessionUpdate {
  sessionUpdate: string;
  [key: string]: unknown;
}

export type CopilotState = "idle" | "starting" | "ready" | "error" | "exited";

export interface ModelInfo {
  id: string;
  name: string;
  description?: string;
}

export interface ModelsState {
  current: string;
  available: ModelInfo[];
}

/** How hard the model reasons; `available` is empty when the current model does not offer a choice. */
export interface EffortState {
  current: string;
  available: string[];
}

/** Copilot's context window size; absent: whatever Copilot has saved. */
export type ContextTier = "default" | "long_context";

/** Copilot's way of working in the panel. Autopilot is deliberately not offered: it implies allow-all. */
export type AgentMode = "agent" | "plan";

export interface AgentModeState {
  current: AgentMode;
  available: AgentMode[];
}

/** A Copilot session saved on this machine, from the panel or from a terminal. */
export interface CopilotSession {
  id: string;
  title: string;
  updatedAt: number;
  cwd: string;
}

export type ExtToHub =
  /** `browserOnly`: the model sees only this extension's tools (no MCP server of the user's, no web, no files). */
  | {
      type: "session.start";
      /** The local folder opened with /folder: Copilot's working directory, which it may read (never write). */
      folder?: string;
      model?: string;
      effort?: string;
      resumeId?: string;
      browserOnly?: boolean;
      contextTier?: ContextTier;
      agent?: string;
    }
  | { type: "agents.list"; folder?: string }
  | { type: "mode.set"; value: AgentMode }
  | { type: "sessions.list" }
  | { type: "effort.set"; value: string }
  | { type: "model.set"; modelId: string }
  | { type: "prompt"; blocks: PromptBlock[] }
  | { type: "cancel" }
  | { type: "permission.reply"; requestId: number; optionId: string | null }
  | { type: "question.reply"; requestId: number; answer: QuestionAnswer }
  | { type: "tool.result"; callId: string; result: ToolResult }
  /** The panel's language: the hub's own messages (errors, statuses) follow it. */
  | { type: "lang"; value: Lang };

export type HubToExt =
  | { type: "host.info"; version: string }
  /** The folder the session can read, resolved by the hub; absent when none is open. */
  | { type: "folder"; path?: string }
  | { type: "status"; copilot: CopilotState; message?: string }
  | ({ type: "models" } & ModelsState)
  | ({ type: "effort" } & EffortState)
  | ({ type: "agentMode" } & AgentModeState)
  | { type: "sessions"; list: CopilotSession[] }
  | { type: "agents"; list: string[] }
  /** Tokens in the model's context, and how many fit. */
  | { type: "usage"; used: number; size: number }
  /** Tokens spent by the session's prompts so far. */
  | { type: "tokens"; input: number; output: number }
  | { type: "session.info"; sessionId: string }
  | { type: "session.update"; update: SessionUpdate }
  | { type: "commands"; commands: CommandInfo[] }
  | { type: "prompt.done"; stopReason: string }
  | { type: "prompt.error"; message: string }
  /** `detail`: the arguments of the tool asking, as JSON. */
  | { type: "permission.request"; requestId: number; title: string; options: PermissionOption[]; detail?: string }
  | { type: "permission.cancelled"; requestId: number }
  | { type: "question.request"; requestId: number; question: Question }
  | { type: "question.cancelled"; requestId: number }
  /** `client` numbers the MCP connection that made the call; `panel`: it belongs to the panel's copilot. */
  | { type: "tool.call"; callId: string; name: string; args: Record<string, unknown>; client?: number; panel?: boolean }
  /** That connection closed. */
  | { type: "client.gone"; client: number };

export type IpcClientMsg = { type: "auth"; token: string; panel?: boolean } | { type: "tool.call"; id: number; name: string; args: Record<string, unknown> };

export type IpcServerMsg = { type: "auth.ok" } | { type: "auth.error"; message: string } | { type: "tool.result"; id: number; result: ToolResult };
