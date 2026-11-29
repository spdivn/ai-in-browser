import { spawn, type SpawnOptions } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { MCP_SERVER_NAME } from "../../shared/constants";
import type { ModelsState, PermissionOption, PromptBlock, SessionUpdate } from "../../shared/protocol";
import { parseQuestion, type Question, type QuestionAnswer } from "../../shared/questions";
import { JsonRpcPeer, RpcError } from "./jsonrpc";

export interface AcpEvents {
  onUpdate(update: SessionUpdate): void;
  /** `signal` aborts when the request is answered as cancelled without the user (cancel, exit, stop). */
  onPermission(req: { title: string; options: PermissionOption[] }, signal: AbortSignal): Promise<string | null>;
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
  "bash",
  "read_bash",
  "stop_bash",
  "list_bash",
  "view",
  "create",
  "edit",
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
  "skill",
];

/** Copilot reports --excluded-tools as an "Info:" chat message: not for the user. */
const isToolInfo = (u: SessionUpdate) =>
  u.sessionUpdate === "agent_message_chunk" &&
  /^Info: (Disabled tools|Unknown tool name)/.test(String((u.content as { text?: unknown } | undefined)?.text ?? ""));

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

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: nessuna risposta entro ${ms / 1000}s`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export class AcpSession {
  private proc?: ChildLike;
  private peer?: JsonRpcPeer;
  private sessionId?: string;
  private permAborts = new Set<AbortController>();
  private modelState?: ModelsState;

  constructor(
    private copilotPath: string,
    private events: AcpEvents,
    private spawnFn: SpawnLike = spawn as unknown as SpawnLike,
    private platform: NodeJS.Platform = process.platform,
  ) {}

  /** Starts a new session, or resumes `resumeId` (Copilot replays its history as session/update). */
  async start(cwd: string, model?: string, resumeId?: string): Promise<void> {
    this.stop();
    // --excluded-tools is variadic: keep it last.
    const args = ["--acp", "--allow-tool", MCP_SERVER_NAME, "--excluded-tools", ...EXCLUDED_TOOLS];
    const isWin = this.platform === "win32";
    // Our browser tools enforce their own permissions, so Copilot must not ask again for them.
    // On Windows a .cmd shim needs a shell; pass one command string to avoid DEP0190.
    const proc = isWin
      ? this.spawnFn(`"${this.copilotPath}" ${args.join(" ")}`, [], { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env, shell: true })
      : this.spawnFn(this.copilotPath, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env });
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
      if (params?.sessionId === this.sessionId) this.events.onUpdate(params.update);
      else if (this.sessionId === undefined && params?.update?.sessionUpdate === "available_commands_update") early = params;
    };
    peer.onRequest = async (method, params: any) => {
      if (method === "session/request_permission") {
        const ac = new AbortController();
        permAborts.add(ac);
        try {
          const optionId = await new Promise<string | null>((resolve, reject) => {
            ac.signal.addEventListener("abort", () => resolve(null), { once: true });
            this.events
              .onPermission({ title: params?.toolCall?.title ?? "Richiesta di permesso", options: params?.options ?? [] }, ac.signal)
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
      finish(code, new Error(`copilot terminato (codice ${code})${tail ? `: ${tail}` : ""}`));
    });

    try {
      await withTimeout(
        peer.request("initialize", {
          protocolVersion: 1,
          // Declaring forms is what makes Copilot ask structured questions instead of guessing.
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
        }),
        HANDSHAKE_TIMEOUT_MS,
        "initialize",
      );
      let res: { sessionId?: string; models?: unknown };
      if (resumeId) {
        // The replay arrives before the response: accept updates for this id already.
        this.sessionId = resumeId;
        res = await withTimeout(
          peer.request<{ models?: unknown }>("session/load", { sessionId: resumeId, cwd, mcpServers: [] }),
          HANDSHAKE_TIMEOUT_MS,
          "session/load",
        );
      } else {
        res = await withTimeout(
          peer.request<{ sessionId: string; models?: unknown }>("session/new", { cwd, mcpServers: [] }),
          HANDSHAKE_TIMEOUT_MS,
          "session/new",
        );
      }
      if (this.proc !== proc) throw new Error("Sessione sostituita durante l'avvio");
      this.sessionId = resumeId ?? res.sessionId;
      if (early && early.sessionId === this.sessionId) this.events.onUpdate(early.update);
      early = undefined;
      this.modelState = parseModels(res.models);
      if (model && this.modelState && model !== this.modelState.current && this.modelState.available.some((m) => m.id === model)) {
        await withTimeout(this.setModel(model), HANDSHAKE_TIMEOUT_MS, "session/set_model");
      }
      ready = true;
    } catch (e) {
      if (this.proc === proc) this.stop();
      throw e;
    }
  }

  async prompt(blocks: PromptBlock[]): Promise<string> {
    if (!this.peer || !this.sessionId) throw new Error("Nessuna sessione attiva");
    const res = await this.peer.request<{ stopReason: string }>("session/prompt", { sessionId: this.sessionId, prompt: blocks });
    return res.stopReason;
  }

  id(): string | undefined {
    return this.sessionId;
  }

  models(): ModelsState | undefined {
    return this.modelState;
  }

  async setModel(modelId: string): Promise<void> {
    if (!this.peer || !this.sessionId) throw new Error("Nessuna sessione attiva");
    await this.peer.request("session/set_model", { sessionId: this.sessionId, modelId });
    if (this.modelState) this.modelState = { ...this.modelState, current: modelId };
  }

  cancel(): void {
    abortAll(this.permAborts);
    if (this.peer && this.sessionId) this.peer.notify("session/cancel", { sessionId: this.sessionId });
  }

  stop(): void {
    const p = this.proc;
    const peer = this.peer;
    this.proc = undefined;
    this.peer = undefined;
    this.sessionId = undefined;
    this.modelState = undefined;
    abortAll(this.permAborts);
    peer?.close(new Error("copilot arrestato"));
    if (p) this.kill(p);
  }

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

function abortAll(set: Set<AbortController>): void {
  for (const ac of set) ac.abort();
  set.clear();
}
