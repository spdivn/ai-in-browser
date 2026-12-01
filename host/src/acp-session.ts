import { spawn, type SpawnOptions } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { LANG_ENV, MCP_SERVER_NAME, PANEL_ENV } from "../../shared/constants";
import { TOOLS } from "../../shared/tools";
import { isAgentName } from "./agents";
import { getHostLang, t } from "./i18n";
import { APP_VERSION } from "../../shared/version";
import type {
  AgentMode,
  AgentModeState,
  ContextTier,
  CopilotSession,
  EffortState,
  ModelsState,
  PermissionOption,
  PromptBlock,
  SessionUpdate,
} from "../../shared/protocol";
import { parseQuestion, type Question, type QuestionAnswer } from "../../shared/questions";
import { JsonRpcPeer, RpcError } from "./jsonrpc";

export interface AcpEvents {
  onUpdate(update: SessionUpdate): void;
  /** `signal` aborts when the request is answered as cancelled without the user (cancel, exit, stop). */
  onPermission(req: { title: string; options: PermissionOption[]; detail?: string }, signal: AbortSignal): Promise<string | null>;
  /** A form Copilot wants filled in. `signal` aborts like the permission one. */
  onQuestion(question: Question, signal: AbortSignal): Promise<QuestionAnswer>;
  onExit(code: number | null, stderrTail?: string): void;
}

export interface ChildLike {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr?: Readable | null;
  pid?: number;
  on(event: "exit", cb: (code: number | null) => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  kill(): unknown;
}

export type SpawnLike = (cmd: string, args: string[], opts: SpawnOptions) => ChildLike;

const HANDSHAKE_TIMEOUT_MS = 30_000;

/** Copilot built-ins that touch the local machine (shell, files, agents): a browser assistant must not use them. */
export const EXCLUDED_TOOLS = [
  // Shell tools: bash on Linux and macOS, powershell on Windows.
  ...["bash", "powershell"].flatMap((shell) => [shell, `read_${shell}`, `stop_${shell}`, `list_${shell}`, `write_${shell}`]),
  "view",
  "create",
  "edit",
  // What some models use instead of create/edit and grep.
  "apply_patch",
  "rg",
  "grep",
  "glob",
  "sql",
  "session_store_sql",
  "task",
  "read_agent",
  "list_agents",
  "write_agent",
  "stop_agent",
  "run_dynamic_workflow",
  "dynamic_workflows_manage",
  "semantic_code_search",
  "lexical_code_search",
  "lsp",
  // Loading extensions runs code on the machine.
  "extensions_manage",
  "extensions_reload",
  "skill",
];

/** How a session is started, beyond folder, model and chat to resume. */
export interface StartOptions {
  browserOnly?: boolean;
  /** The user opened the working directory with /folder: Copilot's read-only file tools are on. */
  readFiles?: boolean;
  contextTier?: ContextTier;
  agent?: string;
}

/** Copilot's built-ins that only read files: /folder turns them on; paths outside the folder still ask through a card. */
export const READ_TOOLS = ["view", "grep", "glob", "rg"];

/** The only tools of a "browser only" session: an allowlist also hides MCP servers nobody can name in advance. */
export const BROWSER_ONLY_TOOLS = [...TOOLS.map((t) => `${MCP_SERVER_NAME}-${t.name}`), "ask_user"];

/** Copilot reports --excluded-tools as an "Info:" chat message: not for the user. */
const isToolInfo = (u: SessionUpdate) =>
  u.sessionUpdate === "agent_message_chunk" &&
  /^Info: (Disabled tools|Unknown tool name)/.test(String((u.content as { text?: unknown } | undefined)?.text ?? ""));

const MAX_DETAIL = 20_000;
/** Control, invisible and direction-changing characters, which could make a text read as another. */
const DECEPTIVE = /[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** What a tool is about to receive, for the user to read before allowing it. */
function describeInput(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  const json = JSON.stringify(input, null, 2).replace(DECEPTIVE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return json.length > MAX_DETAIL ? `${json.slice(0, MAX_DETAIL)}\n… (${t("acp.charsOmitted", { count: json.length - MAX_DETAIL })})` : json;
}

/** Reads Copilot's model list, dropping duplicates and malformed entries. */
function parseModels(raw: any): ModelsState | undefined {
  if (!raw || !Array.isArray(raw.availableModels)) return undefined;
  const seen = new Set<string>();
  const available = [];
  for (const m of raw.availableModels) {
    const id = String(m?.modelId ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    available.push({ id, name: String(m.name ?? id), ...(m.description ? { description: String(m.description) } : {}) });
  }
  return { current: String(raw.currentModelId ?? available[0]?.id ?? ""), available };
}
const STDERR_TAIL_BYTES = 4096;
const EFFORT_ID = "reasoning_effort";

const MODE_PREFIX = "https://agentclientprotocol.com/protocol/session-modes#";
const AGENT_MODES: AgentMode[] = ["agent", "plan"];

/** The modes the panel may offer among a session's config options. */
export function parseAgentMode(raw: unknown): AgentModeState {
  const option = Array.isArray(raw) ? raw.find((o: any) => o?.id === "mode") : undefined;
  const values: string[] = Array.isArray(option?.options) ? option.options.map((o: any) => String(o?.value ?? "")) : [];
  const available = AGENT_MODES.filter((m) => values.includes(MODE_PREFIX + m));
  const current = AGENT_MODES.find((m) => option?.currentValue === MODE_PREFIX + m) ?? "agent";
  return { current, available };
}

const MAX_SESSIONS = 30;

/** Sessions of `session/list`, newest first, without the panel's hidden notes in their titles. */
export function parseSessions(raw: unknown): CopilotSession[] {
  const list = (raw as { sessions?: unknown } | undefined)?.sessions;
  if (!Array.isArray(list)) return [];
  return list
    .map((s: any) => ({
      id: String(s?.sessionId ?? ""),
      title: String(s?.title ?? "")
        .split(/\n\[|<title>/)[0]!
        .trim()
        .slice(0, 80),
      updatedAt: Date.parse(s?.updatedAt) || 0,
      cwd: String(s?.cwd ?? "").slice(0, 200),
    }))
    .filter((s) => s.id && s.title)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSIONS);
}

/** The reasoning effort among a session's config options. */
export function parseEffort(raw: unknown): EffortState {
  const option = Array.isArray(raw) ? raw.find((o: any) => o?.id === EFFORT_ID) : undefined;
  const available = Array.isArray(option?.options) ? option.options.map((o: any) => String(o?.value ?? "")).filter(Boolean) : [];
  return { current: available.length ? String(option.currentValue ?? "") : "", available };
}

/** Rejects with a labelled error when a promise does not settle in time. */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(t("acp.timeout", { label, seconds: ms / 1000 }))), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export class AcpSession {
  private proc?: ChildLike;
  private peer?: JsonRpcPeer;
  private sessionId?: string;
  private permAborts = new Set<AbortController>();
  private modelState?: ModelsState;
  private effortState?: EffortState;
  private modeState?: AgentModeState;
  private spent = { input: 0, output: 0 };

  /** Prepares a session; `copilot` is only spawned by `start`. */
  constructor(
    private copilotPath: string,
    private events: AcpEvents,
    private spawnFn: SpawnLike = spawn as unknown as SpawnLike,
    private platform: NodeJS.Platform = process.platform,
  ) {}

  /** Starts a new session, or resumes `resumeId` (Copilot replays its history as session/update). */
  async start(cwd: string, model?: string, resumeId?: string, options: StartOptions = {}): Promise<void> {
    this.stop();
    // The tool lists are variadic: keep them last.
    const read = options.readFiles ? READ_TOOLS : [];
    const tools = options.browserOnly
      ? ["--disable-builtin-mcps", "--available-tools", ...BROWSER_ONLY_TOOLS, ...read]
      : ["--excluded-tools", ...EXCLUDED_TOOLS.filter((name) => !read.includes(name))];
    // Both values reach a command line (a shell one on Windows): only known shapes.
    const tier = options.contextTier === "default" || options.contextTier === "long_context" ? ["--context", options.contextTier] : [];
    const agent = options.agent && isAgentName(options.agent) ? ["--agent", options.agent] : [];
    const args = ["--acp", "--allow-tool", MCP_SERVER_NAME, ...tier, ...agent, ...tools];
    const isWin = this.platform === "win32";
    const env = { ...process.env, [PANEL_ENV]: "1", [LANG_ENV]: getHostLang() };
    // Our browser tools enforce their own permissions, so Copilot must not ask again for them.
    // On Windows a .cmd shim needs a shell; pass one command string to avoid DEP0190.
    const proc = isWin
      ? this.spawnFn(`"${this.copilotPath}" ${args.join(" ")}`, [], { cwd, stdio: ["pipe", "pipe", "pipe"], env, shell: true })
      : this.spawnFn(this.copilotPath, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env });
    this.proc = proc;
    const peer = new JsonRpcPeer(proc.stdout!, proc.stdin!);
    this.peer = peer;
    const permAborts = new Set<AbortController>();
    this.permAborts = permAborts;
    let ready = false;

    let stderrTail = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });

    // Copilot announces its commands before answering session/new: keep them until the session id is known.
    let early: { sessionId?: string; update: SessionUpdate } | undefined;
    peer.onNotification = (method, params: any) => {
      if (method !== "session/update" || !params?.update || isToolInfo(params.update)) return;
      if (params?.sessionId === this.sessionId) {
        if (params.update.sessionUpdate === "config_option_update") {
          this.effortState = parseEffort(params.update.configOptions);
          this.modeState = parseAgentMode(params.update.configOptions);
        }
        this.events.onUpdate(params.update);
      } else if (this.sessionId === undefined && params?.update?.sessionUpdate === "available_commands_update") early = params;
    };
    peer.onRequest = async (method, params: any) => {
      if (method === "session/request_permission") {
        const ac = new AbortController();
        permAborts.add(ac);
        try {
          const optionId = await new Promise<string | null>((resolve, reject) => {
            ac.signal.addEventListener("abort", () => resolve(null), { once: true });
            this.events
              .onPermission(
                {
                  title: params?.toolCall?.title ?? t("acp.permissionTitle"),
                  options: params?.options ?? [],
                  detail: describeInput(params?.toolCall?.rawInput),
                },
                ac.signal,
              )
              .then(resolve, reject);
          });
          return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
        } finally {
          permAborts.delete(ac);
        }
      }
      const question = method === "elicitation/create" ? parseQuestion(params) : undefined;
      if (question) {
        const ac = new AbortController();
        permAborts.add(ac);
        try {
          return await new Promise<QuestionAnswer>((resolve, reject) => {
            ac.signal.addEventListener("abort", () => resolve({ action: "cancel" }), { once: true });
            this.events.onQuestion(question, ac.signal).then(resolve, reject);
          });
        } finally {
          permAborts.delete(ac);
        }
      }
      throw new RpcError(-32601, `Method not supported: ${method}`);
    };

    let finished = false;
    /** Runs once when the copilot process ends or fails: rejects what is pending and reports the exit. */
    const finish = (code: number | null, err: Error) => {
      if (finished) return;
      finished = true;
      abortAll(permAborts);
      peer.close(err);
      if (this.proc === proc) {
        this.proc = undefined;
        this.peer = undefined;
        this.sessionId = undefined;
        if (ready) this.events.onExit(code, stderrTail.trim() || undefined);
      }
    };
    proc.on("error", (err) => finish(null, err));
    proc.on("exit", (code) => {
      const tail = stderrTail.trim();
      finish(code, new Error(`${t("copilot.exited", { code })}${tail ? `: ${tail}` : ""}`));
    });

    try {
      await withTimeout(
        peer.request("initialize", {
          protocolVersion: 1,
          // A client that does not name itself is treated by Copilot as automation, not as a person.
          clientInfo: { name: MCP_SERVER_NAME, version: APP_VERSION },
          // Declaring forms is what makes Copilot ask structured questions instead of guessing.
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
        }),
        HANDSHAKE_TIMEOUT_MS,
        "initialize",
      );
      let res: { sessionId?: string; models?: unknown; configOptions?: unknown };
      if (resumeId) {
        // The replay arrives before the response: accept updates for this id already.
        this.sessionId = resumeId;
        res = await withTimeout(
          peer.request<{ models?: unknown; configOptions?: unknown }>("session/load", { sessionId: resumeId, cwd, mcpServers: [] }),
          HANDSHAKE_TIMEOUT_MS,
          "session/load",
        );
      } else {
        res = await withTimeout(
          peer.request<{ sessionId: string; models?: unknown; configOptions?: unknown }>("session/new", { cwd, mcpServers: [] }),
          HANDSHAKE_TIMEOUT_MS,
          "session/new",
        );
      }
      if (this.proc !== proc) throw new Error(t("acp.replaced"));
      this.sessionId = resumeId ?? res.sessionId;
      if (early && early.sessionId === this.sessionId) this.events.onUpdate(early.update);
      early = undefined;
      this.modelState = parseModels(res.models);
      if (res.configOptions) {
        this.effortState = parseEffort(res.configOptions);
        this.modeState = parseAgentMode(res.configOptions);
      }
      if (model && this.modelState && model !== this.modelState.current && this.modelState.available.some((m) => m.id === model)) {
        await withTimeout(this.setModel(model), HANDSHAKE_TIMEOUT_MS, "session/set_model");
      }
      ready = true;
    } catch (e) {
      if (this.proc === proc) this.stop();
      throw e;
    }
  }

  /** Sends the user's message and resolves with the reason the answer stopped, after reporting token use. */
  async prompt(blocks: PromptBlock[]): Promise<string> {
    if (!this.peer || !this.sessionId) throw new Error(t("acp.noSession"));
    const res = await this.peer.request<{ stopReason: string; usage?: { inputTokens?: number; outputTokens?: number } }>("session/prompt", {
      sessionId: this.sessionId,
      prompt: blocks,
    });
    if (res.usage) {
      this.spent.input += Number(res.usage.inputTokens) || 0;
      this.spent.output += Number(res.usage.outputTokens) || 0;
      this.events.onUpdate({ sessionUpdate: "token_totals", ...this.spent });
    }
    return res.stopReason;
  }

  /** The current Copilot session id, if one is open. */
  id(): string | undefined {
    return this.sessionId;
  }

  /** The models offered by Copilot and the one in use. */
  models(): ModelsState | undefined {
    return this.modelState;
  }

  /** Switches the model of the open session. */
  async setModel(modelId: string): Promise<void> {
    if (!this.peer || !this.sessionId) throw new Error(t("acp.noSession"));
    await this.peer.request("session/set_model", { sessionId: this.sessionId, modelId });
    if (this.modelState) this.modelState = { ...this.modelState, current: modelId };
  }

  /** The reasoning effort levels of the current model and the one in use. */
  effort(): EffortState | undefined {
    return this.effortState;
  }

  /** Ignored when the current model does not offer `value`. */
  async setEffort(value: string): Promise<void> {
    if (!this.effortState?.available.includes(value)) return;
    /** Asks Copilot to apply the chosen effort, with a time limit. */
    const set = () => {
      if (!this.peer || !this.sessionId) throw new Error(t("acp.noSession"));
      const params = { sessionId: this.sessionId, configId: EFFORT_ID, value };
      return withTimeout(this.peer.request("session/set_config_option", params), HANDSHAKE_TIMEOUT_MS, "session/set_config_option");
    };
    try {
      await set();
    } catch (e) {
      // Copilot 1.0.117 refuses on a fresh session until its model has been set explicitly.
      if (!this.modelState) throw e;
      await this.setModel(this.modelState.current);
      await set();
    }
    this.effortState = { ...this.effortState, current: value };
  }

  /** The available working modes (agent, plan) and the one in use. */
  agentMode(): AgentModeState | undefined {
    return this.modeState;
  }

  /** Switches between agent and plan mode; unknown modes are ignored. */
  async setAgentMode(mode: AgentMode): Promise<void> {
    if (!this.modeState?.available.includes(mode)) return;
    if (!this.peer || !this.sessionId) throw new Error(t("acp.noSession"));
    const params = { sessionId: this.sessionId, configId: "mode", value: MODE_PREFIX + mode };
    await withTimeout(this.peer.request("session/set_config_option", params), HANDSHAKE_TIMEOUT_MS, "session/set_config_option");
    this.modeState = { ...this.modeState, current: mode };
  }

  /** The sessions Copilot has saved; empty before a session is running. */
  async listSessions(): Promise<CopilotSession[]> {
    if (!this.peer) return [];
    return parseSessions(await withTimeout(this.peer.request("session/list", {}), HANDSHAKE_TIMEOUT_MS, "session/list"));
  }

  /** Asks Copilot to stop the current answer and withdraws its pending permission requests. */
  cancel(): void {
    abortAll(this.permAborts);
    if (this.peer && this.sessionId) this.peer.notify("session/cancel", { sessionId: this.sessionId });
  }

  /** Ends the session and the copilot process. */
  stop(): void {
    const p = this.proc;
    const peer = this.peer;
    this.proc = undefined;
    this.peer = undefined;
    this.sessionId = undefined;
    this.modelState = undefined;
    this.effortState = undefined;
    this.modeState = undefined;
    this.spent = { input: 0, output: 0 };
    abortAll(this.permAborts);
    peer?.close(new Error(t("copilot.stopped")));
    if (p) this.kill(p);
  }

  /** Kills copilot; on Windows the whole process tree, since a shell sits in between. */
  private kill(p: ChildLike): void {
    if (this.platform === "win32" && p.pid) {
      // proc.kill() would only kill the cmd.exe shell, not copilot itself.
      try {
        this.spawnFn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore" }).on("error", () => {});
      } catch {
        /* best effort */
      }
    } else {
      p.kill();
    }
  }
}

/** Aborts every pending request in the set and empties it. */
function abortAll(set: Set<AbortController>): void {
  for (const ac of set) ac.abort();
  set.clear();
}
