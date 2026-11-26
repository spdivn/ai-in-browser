import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import type { IpcClientMsg, IpcServerMsg, ToolResult } from "../../shared/protocol";
import { LineDecoder, encodeLine } from "./ndjson";

export type ToolHandler = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function startIpcServer(opts: { path: string; token: string; onToolCall: ToolHandler }): Promise<net.Server> {
  const isPipe = process.platform === "win32";
  if (!isPipe) fs.rmSync(opts.path, { force: true });

  const server = net.createServer((sock) => {
    let authed = false;
    const decoder = new LineDecoder();
    const send = (m: IpcServerMsg) => {
      if (!sock.destroyed) sock.write(encodeLine(m));
    };
    sock.on("error", () => {});
    sock.on("data", (chunk) => {
      for (const line of decoder.push(chunk)) {
        let msg: IpcClientMsg;
        try {
          msg = JSON.parse(line);
        } catch {
          sock.destroy();
          return;
        }
        if (typeof msg !== "object" || msg === null) {
          sock.destroy();
          return;
        }
        if (!authed) {
          if (msg.type === "auth" && tokenMatches(msg.token, opts.token)) {
            authed = true;
            send({ type: "auth.ok" });
            continue;
          }
          send({ type: "auth.error", message: "invalid token" });
          sock.end();
          return;
        }
        if (msg.type === "tool.call" && typeof msg.id === "number" && typeof msg.name === "string") {
          const { id, name } = msg;
          const args = typeof msg.args === "object" && msg.args !== null && !Array.isArray(msg.args) ? msg.args : {};
          opts
            .onToolCall(name, args)
            .catch((e: unknown): ToolResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
            .then((result) => send({ type: "tool.result", id, result }));
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (!isPipe) fs.chmodSync(opts.path, 0o600);
  return server;
}
