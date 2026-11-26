import { spawn, type SpawnOptions } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { MCP_SERVER_NAME } from "../../shared/constants";
import type { PermissionOption, PromptBlock, SessionUpdate } from "../../shared/protocol";
import { JsonRpcPeer, RpcError } from "./jsonrpc";

export interface AcpEvents {
  onUpdate(update: SessionUpdate): void;
  onPermission(req: { title: string; options: PermissionOption[] }): Promise<string | null>;
  onExit(code: number | null): void;
}

export interface ChildLike {
  stdin: Writable | null;
  stdout: Readable | null;
  on(event: "exit", cb: (code: number | null) => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  kill(): unknown;
}

export type SpawnLike = (cmd: string, args: string[], opts: SpawnOptions) => ChildLike;

export class AcpSession {
  private proc?: ChildLike;
  private peer?: JsonRpcPeer;
  private sessionId?: string;

  constructor(
    private copilotPath: string,
    private events: AcpEvents,
    private spawnFn: SpawnLike = spawn as unknown as SpawnLike,
  ) {}

  async start(cwd: string): Promise<void> {
    this.stop();
    const isWin = process.platform === "win32";
    const cmd = isWin ? `"${this.copilotPath}"` : this.copilotPath;
    // Our browser tools enforce their own permissions, so Copilot must not ask again for them.
    const proc = this.spawnFn(cmd, ["--acp", "--allow-tool", MCP_SERVER_NAME], { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env, shell: isWin });
    this.proc = proc;
    const peer = new JsonRpcPeer(proc.stdout!, proc.stdin!);
    this.peer = peer;

    peer.onNotification = (method, params: any) => {
      if (method === "session/update" && params?.sessionId === this.sessionId) this.events.onUpdate(params.update);
    };
    peer.onRequest = async (method, params: any) => {
      if (method === "session/request_permission") {
        const optionId = await this.events.onPermission({
          title: params?.toolCall?.title ?? "Richiesta di permesso",
          options: params?.options ?? [],
        });
        return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
      }
      throw new RpcError(-32601, `Method not supported: ${method}`);
    };
    proc.on("error", (err) => peer.close(err));
    proc.on("exit", (code) => {
      peer.close(new Error(`copilot terminato (codice ${code})`));
      if (this.proc === proc) {
        this.proc = undefined;
        this.sessionId = undefined;
        this.events.onExit(code);
      }
    });

    await peer.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const res = await peer.request<{ sessionId: string }>("session/new", { cwd, mcpServers: [] });
    this.sessionId = res.sessionId;
  }

  async prompt(blocks: PromptBlock[]): Promise<string> {
    if (!this.peer || !this.sessionId) throw new Error("Nessuna sessione attiva");
    const res = await this.peer.request<{ stopReason: string }>("session/prompt", { sessionId: this.sessionId, prompt: blocks });
    return res.stopReason;
  }

  cancel(): void {
    if (this.peer && this.sessionId) this.peer.notify("session/cancel", { sessionId: this.sessionId });
  }

  stop(): void {
    const p = this.proc;
    this.proc = undefined;
    this.sessionId = undefined;
    p?.kill();
  }
}
