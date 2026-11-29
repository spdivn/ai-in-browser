import type { CommandInfo } from "./commands";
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

export type ExtToHub =
  | { type: "session.start"; cwd?: string; model?: string; resumeId?: string }
  | { type: "model.set"; modelId: string }
  | { type: "prompt"; blocks: PromptBlock[] }
  | { type: "cancel" }
  | { type: "permission.reply"; requestId: number; optionId: string | null }
  | { type: "question.reply"; requestId: number; answer: QuestionAnswer }
  | { type: "tool.result"; callId: string; result: ToolResult };

export type HubToExt =
  | { type: "host.info"; version: string }
  | { type: "status"; copilot: CopilotState; message?: string }
  | ({ type: "models" } & ModelsState)
  | { type: "session.info"; sessionId: string }
  | { type: "session.update"; update: SessionUpdate }
  | { type: "commands"; commands: CommandInfo[] }
  | { type: "prompt.done"; stopReason: string }
  | { type: "prompt.error"; message: string }
  | { type: "permission.request"; requestId: number; title: string; options: PermissionOption[] }
  | { type: "permission.cancelled"; requestId: number }
  | { type: "question.request"; requestId: number; question: Question }
  | { type: "question.cancelled"; requestId: number }
  | { type: "tool.call"; callId: string; name: string; args: Record<string, unknown> };

export type IpcClientMsg = { type: "auth"; token: string } | { type: "tool.call"; id: number; name: string; args: Record<string, unknown> };

export type IpcServerMsg = { type: "auth.ok" } | { type: "auth.error"; message: string } | { type: "tool.result"; id: number; result: ToolResult };
