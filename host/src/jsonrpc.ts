import type { Readable, Writable } from "node:stream";
import { LineDecoder, encodeLine } from "./ndjson";

export class RpcError extends Error {
  /** An error answer of the JSON-RPC protocol, with its numeric code. */
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class JsonRpcPeer {
  /** Answers a request from the other side; by default every method is unknown. Replaced by the owner of the peer. */
  onRequest: (method: string, params: unknown) => Promise<unknown> = async (method) => {
    throw new RpcError(-32601, `Method not found: ${method}`);
  };
  /** Receives notifications from the other side; ignores them until replaced. */
  onNotification: (method: string, params: unknown) => void = () => {};

  private nextId = 1;
  private pending = new Map<number, Pending>();
  private decoder = new LineDecoder();

  /** Speaks JSON-RPC 2.0, one message per line, reading from `input` and writing to `output`. */
  constructor(
    input: Readable,
    private output: Writable,
  ) {
    input.on("data", (chunk: Buffer) => this.handleChunk(chunk));
    output.on("error", (e) => this.close(e));
  }

  /** Sends a request and resolves with its result, or rejects with the error the other side returns. */
  request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** Sends a message that expects no answer. */
  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  /** Rejects every request still waiting for an answer. */
  close(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  /** Writes one message, unless the output is already closed. */
  private write(msg: unknown): void {
    if (this.output.writable) this.output.write(encodeLine(msg));
  }

  /** Splits incoming bytes into messages and dispatches each as a response, request or notification. */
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
