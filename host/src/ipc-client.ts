import net from "node:net";
import type { IpcServerMsg, ToolResult } from "../../shared/protocol";
import { LineDecoder, encodeLine } from "./ndjson";

export const NOT_CONNECTED = "Browser non connesso: apri Chrome con l'estensione Copilot in Browser attiva.";
const CALL_TIMEOUT_MS = 120_000;
const CONNECTION_LOST = "Connessione al browser persa.";

export class HubClient {
  private sock?: net.Socket;
  private connecting?: Promise<net.Socket>;
  private connectingSock?: net.Socket;
  private closed = false;
  private nextId = 1;
  private pending = new Map<number, (r: ToolResult) => void>();

  /** Remembers the hub's socket path and access token; nothing is opened until the first call. */
  constructor(
    private path: string,
    private token: string,
    private panel = false,
  ) {}

  /** Runs a browser tool through the hub. Never rejects: connection problems and timeouts come back as tool errors. */
  async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    let sock: net.Socket;
    try {
      sock = await this.connect();
    } catch (e) {
      return { ok: false, error: `${NOT_CONNECTED} (${e instanceof Error ? e.message : String(e)})` };
    }
    if (sock.destroyed || !sock.writable) return { ok: false, error: CONNECTION_LOST };
    const id = this.nextId++;
    return new Promise<ToolResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: "Timeout: il browser non ha risposto." });
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      sock.write(encodeLine({ type: "tool.call", id, name, args }));
    });
  }

  /** Closes the connection for good: later calls fail instead of reconnecting. */
  close(): void {
    this.closed = true;
    this.connectingSock?.destroy();
    this.sock?.destroy();
  }

  /** Returns the open socket, or connects; calls made while connecting share the same attempt. */
  private connect(): Promise<net.Socket> {
    if (this.closed) return Promise.reject(new Error("client closed"));
    if (this.sock && !this.sock.destroyed) return Promise.resolve(this.sock);
    this.connecting ??= this.doConnect().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  /** Opens the socket, authenticates with the token and routes each result to the call that waits for it. */
  private doConnect(): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.path);
      this.connectingSock = sock;
      const decoder = new LineDecoder();
      let authed = false;
      /** Gives up this connection attempt and rejects it. */
      const fail = (e: Error) => {
        if (this.connectingSock === sock) this.connectingSock = undefined;
        sock.destroy();
        reject(e);
      };
      sock.on("error", (e) => {
        if (!authed) fail(e);
      });
      sock.on("connect", () => sock.write(encodeLine({ type: "auth", token: this.token, ...(this.panel ? { panel: true } : {}) })));
      sock.on("data", (chunk) => {
        for (const line of decoder.push(chunk)) {
          let msg: IpcServerMsg;
          try {
            msg = JSON.parse(line) as IpcServerMsg;
          } catch {
            continue;
          }
          if (typeof msg !== "object" || msg === null) continue;
          if (msg.type === "auth.ok") {
            if (this.connectingSock === sock) this.connectingSock = undefined;
            if (this.closed) return fail(new Error("client closed"));
            authed = true;
            this.sock = sock;
            resolve(sock);
          } else if (msg.type === "auth.error") {
            return fail(new Error(msg.message));
          } else if (msg.type === "tool.result") {
            this.pending.get(msg.id)?.(msg.result);
            this.pending.delete(msg.id);
          }
        }
      });
      sock.on("close", () => {
        if (this.connectingSock === sock) this.connectingSock = undefined;
        if (!authed) return reject(new Error("connection closed"));
        if (this.sock === sock) this.sock = undefined;
        for (const r of this.pending.values()) r({ ok: false, error: CONNECTION_LOST });
        this.pending.clear();
      });
    });
  }
}
