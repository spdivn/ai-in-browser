import type { ExtToHub, HubToExt, PromptBlock, ToolResult } from "../../shared/protocol";
import type { AcpEvents } from "./acp-session";

export interface SessionLike {
  start(cwd: string): Promise<void>;
  prompt(blocks: PromptBlock[]): Promise<string>;
  cancel(): void;
  stop(): void;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function describeStartError(e: unknown): string {
  const m = errMsg(e);
  if (/ENOENT/.test(m)) return "Copilot CLI non trovato. Reinstalla l'host con `npm run install-host`.";
  if (/auth|login|unauthori/i.test(m)) return "Copilot non autenticato: esegui `copilot login` nel terminale.";
  return m;
}

export class Hub {
  private session: SessionLike;
  private pendingTools = new Map<string, (r: ToolResult) => void>();
  private pendingPerms = new Map<number, (optionId: string | null) => void>();
  private seq = 0;

  constructor(
    private send: (m: HubToExt) => void,
    makeSession: (events: AcpEvents) => SessionLike,
    private defaultCwd: string,
  ) {
    this.session = makeSession({
      onUpdate: (update) => this.send({ type: "session.update", update }),
      onPermission: ({ title, options }, signal) =>
        new Promise((resolve) => {
          const requestId = ++this.seq;
          this.pendingPerms.set(requestId, resolve);
          // AcpSession already answered "cancelled" (cancel/exit/stop): drop the entry so a late reply is ignored.
          signal?.addEventListener("abort", () => this.pendingPerms.delete(requestId), { once: true });
          this.send({ type: "permission.request", requestId, title, options });
        }),
      onExit: (code, stderrTail) =>
        this.send({ type: "status", copilot: "exited", message: `copilot terminato (codice ${code})${stderrTail ? `: ${stderrTail}` : ""}` }),
    });
  }

  async handle(msg: ExtToHub): Promise<void> {
    switch (msg.type) {
      case "session.start":
        this.send({ type: "status", copilot: "starting" });
        try {
          await this.session.start(msg.cwd?.trim() || this.defaultCwd);
          this.send({ type: "status", copilot: "ready" });
        } catch (e) {
          this.send({ type: "status", copilot: "error", message: describeStartError(e) });
        }
        break;
      case "prompt":
        try {
          this.send({ type: "prompt.done", stopReason: await this.session.prompt(msg.blocks) });
        } catch (e) {
          this.send({ type: "prompt.error", message: errMsg(e) });
        }
        break;
      case "cancel":
        this.session.cancel();
        break;
      case "permission.reply":
        this.pendingPerms.get(msg.requestId)?.(msg.optionId);
        this.pendingPerms.delete(msg.requestId);
        break;
      case "tool.result":
        this.pendingTools.get(msg.callId)?.(msg.result);
        this.pendingTools.delete(msg.callId);
        break;
    }
  }

  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const callId = `t${++this.seq}`;
    return new Promise((resolve) => {
      this.pendingTools.set(callId, resolve);
      this.send({ type: "tool.call", callId, name, args });
    });
  }

  shutdown(): void {
    this.session.stop();
    for (const r of this.pendingTools.values()) r({ ok: false, error: "Hub terminato" });
    for (const r of this.pendingPerms.values()) r(null);
    this.pendingTools.clear();
    this.pendingPerms.clear();
  }
}
