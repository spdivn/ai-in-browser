import { blockedCommand, parseCommands } from "../../shared/commands";
import type {
  AgentMode,
  AgentModeState,
  CopilotSession,
  EffortState,
  ExtToHub,
  HubToExt,
  ModelsState,
  PromptBlock,
  SessionUpdate,
  ToolResult,
} from "../../shared/protocol";
import type { QuestionAnswer } from "../../shared/questions";
import { parseAgentMode, parseEffort, type AcpEvents, type StartOptions } from "./acp-session";
import { listAgents } from "./agents";
import { setHostLang, t } from "./i18n";
import { resolveFolder } from "./folder";

export interface SessionLike {
  start(cwd: string, model?: string, resumeId?: string, options?: StartOptions): Promise<void>;
  agentMode?(): AgentModeState | undefined;
  setAgentMode?(mode: AgentMode): Promise<void>;
  listSessions?(): Promise<CopilotSession[]>;
  id(): string | undefined;
  models(): ModelsState | undefined;
  setModel(modelId: string): Promise<void>;
  effort(): EffortState | undefined;
  setEffort(value: string): Promise<void>;
  prompt(blocks: PromptBlock[]): Promise<string>;
  cancel(): void;
  stop(): void;
}

// Longer than browser-mcp's own 120 s IPC timeout, so the client normally gives up first.
export const TOOL_CALL_TIMEOUT_MS = 130_000;

/** The message of an Error, or the thrown value as a string. */
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Turns a failed Copilot start into a message that tells the user what to do (not installed, not logged in). */
export function describeStartError(e: unknown): string {
  const m = errMsg(e);
  if (/ENOENT/.test(m)) return t("start.noCopilot");
  if (/auth|login|unauthori/i.test(m)) return t("start.noAuth");
  return m;
}

export class Hub {
  private session: SessionLike;
  private pendingTools = new Map<string, (r: ToolResult) => void>();
  private pendingPerms = new Map<number, (optionId: string | null) => void>();
  private pendingQuestions = new Map<number, (answer: QuestionAnswer) => void>();
  private seq = 0;
  private startGen = 0;

  /** Creates the Copilot session and forwards everything it reports (updates, permissions, questions, exit) to the extension. */
  constructor(
    /** Returns false when the message could not be delivered (e.g. too large). */
    private send: (m: HubToExt) => boolean,
    makeSession: (events: AcpEvents) => SessionLike,
    private defaultCwd: string,
  ) {
    this.session = makeSession({
      onUpdate: (update) => {
        if (update.sessionUpdate === "token_totals") this.send({ type: "tokens", input: Number(update.input), output: Number(update.output) });
        else if (update.sessionUpdate === "usage_update") {
          const used = Number(update.used);
          const size = Number(update.size);
          if (used >= 0 && size > 0) this.send({ type: "usage", used, size });
        } else if (update.sessionUpdate === "available_commands_update") this.send({ type: "commands", commands: parseCommands(update.availableCommands) });
        else if (update.sessionUpdate === "config_option_update") {
          this.send({ type: "effort", ...parseEffort(update.configOptions) });
          const mode = parseAgentMode(update.configOptions);
          if (mode.available.length) this.send({ type: "agentMode", ...mode });
        } else this.send({ type: "session.update", update: shrinkReplayedImage(update) });
      },
      onPermission: ({ title, options, detail }, signal) =>
        new Promise((resolve) => {
          const requestId = ++this.seq;
          this.pendingPerms.set(requestId, resolve);
          // AcpSession already answered "cancelled" (cancel/exit/stop): drop the entry so a late reply is ignored.
          // Tell the extension to drop the card too.
          signal?.addEventListener(
            "abort",
            () => {
              if (this.pendingPerms.delete(requestId)) this.send({ type: "permission.cancelled", requestId });
            },
            { once: true },
          );
          if (!this.send({ type: "permission.request", requestId, title, options, ...(detail ? { detail } : {}) })) {
            this.pendingPerms.delete(requestId);
            resolve(null);
          }
        }),
      onQuestion: (question, signal) =>
        new Promise((resolve) => {
          const requestId = ++this.seq;
          this.pendingQuestions.set(requestId, resolve);
          signal?.addEventListener(
            "abort",
            () => {
              if (this.pendingQuestions.delete(requestId)) this.send({ type: "question.cancelled", requestId });
            },
            { once: true },
          );
          if (!this.send({ type: "question.request", requestId, question })) {
            this.pendingQuestions.delete(requestId);
            resolve({ action: "cancel" });
          }
        }),
      onExit: (code, stderrTail) =>
        this.send({ type: "status", copilot: "exited", message: `${t("copilot.exited", { code })}${stderrTail ? `: ${stderrTail}` : ""}` }),
    });
  }

  /** First messages of a new hub: its version (checked by the extension), then the idle status. */
  hello(version: string): void {
    this.send({ type: "host.info", version });
    this.send({ type: "status", copilot: "idle" });
  }

  /** Carries out one message from the extension: start a session, send a prompt, change a setting or deliver a reply. */
  async handle(msg: ExtToHub): Promise<void> {
    switch (msg.type) {
      case "lang":
        setHostLang(msg.value);
        break;
      case "session.start": {
        // A newer session.start stops the current one: the superseded start must not report anything.
        const gen = ++this.startGen;
        this.send({ type: "status", copilot: "starting" });
        try {
          const folder = msg.folder?.trim() ? resolveFolder(msg.folder, this.defaultCwd) : undefined;
          if (msg.folder?.trim() && !folder) this.send({ type: "prompt.error", message: t("folder.notFound", { path: msg.folder.trim() }) });
          const options: StartOptions = {
            ...(folder ? { readFiles: true } : {}),
            ...(msg.browserOnly ? { browserOnly: true } : {}),
            ...(msg.contextTier ? { contextTier: msg.contextTier } : {}),
            ...(msg.agent ? { agent: msg.agent } : {}),
          };
          const extra: [StartOptions?] = Object.keys(options).length ? [options] : [];
          await this.session.start(folder ?? this.defaultCwd, msg.model, msg.resumeId, ...extra);
          if (msg.folder?.trim() && gen === this.startGen) this.send(folder ? { type: "folder", path: folder } : { type: "folder" });
          // A preference the model refuses must not cost the session.
          if (msg.effort && gen === this.startGen) await this.session.setEffort(msg.effort).catch(() => {});
          if (gen === this.startGen) {
            const sessionId = this.session.id();
            if (sessionId) this.send({ type: "session.info", sessionId });
            const models = this.session.models();
            if (models) this.send({ type: "models", ...models });
            const effort = this.session.effort();
            if (effort) this.send({ type: "effort", ...effort });
            const mode = this.session.agentMode?.();
            if (mode) this.send({ type: "agentMode", ...mode });
            this.send({ type: "status", copilot: "ready" });
          }
        } catch (e) {
          if (gen === this.startGen) this.send({ type: "status", copilot: "error", message: describeStartError(e) });
        }
        break;
      }
      case "prompt": {
        const first = msg.blocks[0];
        const blocked = first?.type === "text" ? blockedCommand(first.text) : undefined;
        if (blocked) {
          this.send({ type: "prompt.error", message: t("prompt.blocked", { name: blocked }) });
          break;
        }
        // A session.start while this prompt runs ends it: the new chat must hear nothing of it.
        const gen = this.startGen;
        try {
          const stopReason = await this.session.prompt(msg.blocks);
          if (gen === this.startGen) this.send({ type: "prompt.done", stopReason });
        } catch (e) {
          if (gen === this.startGen) this.send({ type: "prompt.error", message: errMsg(e) });
        }
        break;
      }
      case "model.set":
        try {
          await this.session.setModel(msg.modelId);
          const models = this.session.models();
          if (models) this.send({ type: "models", ...models });
        } catch (e) {
          this.send({ type: "prompt.error", message: t("model.failed", { error: errMsg(e) }) });
        }
        break;
      case "effort.set":
        try {
          await this.session.setEffort(msg.value);
          const effort = this.session.effort();
          if (effort) this.send({ type: "effort", ...effort });
        } catch (e) {
          this.send({ type: "prompt.error", message: t("effort.failed", { error: errMsg(e) }) });
        }
        break;
      case "mode.set":
        try {
          await this.session.setAgentMode?.(msg.value);
          const mode = this.session.agentMode?.();
          if (mode) this.send({ type: "agentMode", ...mode });
        } catch (e) {
          this.send({ type: "prompt.error", message: t("mode.failed", { error: errMsg(e) }) });
        }
        break;
      case "agents.list":
        this.send({ type: "agents", list: listAgents((msg.folder?.trim() && resolveFolder(msg.folder, this.defaultCwd)) || this.defaultCwd) });
        break;
      case "sessions.list":
        this.send({ type: "sessions", list: (await this.session.listSessions?.().catch(() => [])) ?? [] });
        break;
      case "cancel":
        this.session.cancel();
        break;
      case "permission.reply":
        this.pendingPerms.get(msg.requestId)?.(msg.optionId);
        this.pendingPerms.delete(msg.requestId);
        break;
      case "question.reply":
        this.pendingQuestions.get(msg.requestId)?.(msg.answer);
        this.pendingQuestions.delete(msg.requestId);
        break;
      case "tool.result":
        this.pendingTools.get(msg.callId)?.(msg.result);
        this.pendingTools.delete(msg.callId);
        break;
    }
  }

  /** Asks the extension to run a browser tool for an MCP client and resolves with its result, or with an error after a timeout. */
  callTool(name: string, args: Record<string, unknown>, client?: number, panel?: boolean): Promise<ToolResult> {
    const callId = `t${++this.seq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingTools.delete(callId)) resolve({ ok: false, error: t("tool.timeout") });
      }, TOOL_CALL_TIMEOUT_MS);
      this.pendingTools.set(callId, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      if (!this.send({ type: "tool.call", callId, name, args, ...(client === undefined ? {} : { client }), ...(panel ? { panel } : {}) })) {
        clearTimeout(timer);
        this.pendingTools.delete(callId);
        resolve({ ok: false, error: t("tool.argsTooLarge") });
      }
    });
  }

  /** Tells the extension that the MCP connection with this number closed. */
  clientGone(client: number): void {
    this.send({ type: "client.gone", client });
  }

  /** Stops Copilot and settles everything still waiting, so that no caller hangs. */
  shutdown(): void {
    this.session.stop();
    for (const r of this.pendingTools.values()) r({ ok: false, error: t("hub.stopped") });
    for (const r of this.pendingPerms.values()) r(null);
    for (const r of this.pendingQuestions.values()) r({ action: "cancel" });
    this.pendingQuestions.clear();
    this.pendingTools.clear();
    this.pendingPerms.clear();
  }
}

/** Base64 length above which a replayed image would not fit Chrome's 1 MB host→browser message cap. */
const MAX_REPLAYED_IMAGE = 700_000;

/** Resumed chats replay the user's images: keep the small ones, send only a placeholder for the rest. */
function shrinkReplayedImage(update: SessionUpdate): SessionUpdate {
  const c = update.content as { type?: string; mimeType?: string; data?: string } | undefined;
  if (update.sessionUpdate !== "user_message_chunk" || c?.type !== "image" || (c.data?.length ?? 0) <= MAX_REPLAYED_IMAGE) return update;
  return { ...update, content: { type: "image", mimeType: c.mimeType } };
}
