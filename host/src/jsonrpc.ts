import type { Readable, Writable } from "node:stream";
import { LineDecoder, encodeLine } from "./ndjson";

export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class JsonRpcPeer {
  onRequest: (method: string, params: unknown) => Promise<unknown> = async (method) => {
    throw new RpcError(-32601, `Method not found: ${method}`);
  };
  onNotification: (method: string, params: unknown) => void = () => {};

  private nextId = 1;
  private pending = new Map<number, Pending>();
  private decoder = new LineDecoder();

  constructor(
    input: Readable,
    private output: Writable,
  ) {
    input.on("data", (chunk: Buffer) => this.handleChunk(chunk));
    output.on("error", (e) => this.close(e));
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  close(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private write(msg: unknown): void {
    if (this.output.writable) this.output.write(encodeLine(msg));
  }

  private handleChunk(chunk: Buffer): void {
    for (const line of this.decoder.push(chunk)) {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.method === "string" && msg.id !== undefined) {
        let pending: Promise<unknown>;
        try {
          pending = Promise.resolve(this.onRequest(msg.method, msg.params));
        } catch (e) {
          pending = Promise.reject(e);
        }
        pending.then(
          (result) => this.write({ jsonrpc: "2.0", id: msg.id, result }),
          (e: unknown) =>
            this.write({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: e instanceof RpcError ? e.code : -32603, message: e instanceof Error ? e.message : String(e) },
            }),
        );
      } else if (typeof msg.method === "string") {
        try {
          this.onNotification(msg.method, msg.params);
        } catch {
          // a faulty handler must not break the data listener
        }
      } else if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new RpcError(msg.error.code, msg.error.message));
        else p.resolve(msg.result);
      }
    }
  }
}
