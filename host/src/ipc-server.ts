import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { IpcClientMsg, IpcServerMsg, ToolResult } from "../../shared/protocol";
import { t } from "./i18n";
import { LineDecoder, encodeLine } from "./ndjson";

/** `client` numbers the connection the call came from; `panel`: it belongs to the panel's copilot. */
export type ToolHandler = (name: string, args: Record<string, unknown>, client: number, panel: boolean) => Promise<ToolResult>;

const AUTH_TIMEOUT_MS = 5000;
// Shared by every server of the process: a hub listens on two sockets, and client numbers must not collide.
let clients = 0;
const MAX_PREAUTH_BYTES = 64 * 1024;

/** Compares the client's token with ours in constant time. */
function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** File information without following links, or undefined when the path does not exist. */
function lstatOrUndefined(p: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** Removes `hub-<pid>.sock` files left in `dir` by hubs that are no longer running (a killed hub cannot clean up). */
export function removeStaleSockets(dir: string, isAlive: (pid: number) => boolean = pidAlive): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const pid = Number(/^hub-(\d+)\.sock$/.exec(name)?.[1]);
    if (pid && !isAlive(pid)) fs.rmSync(path.join(dir, name), { force: true });
  }
}

/** Whether a process with this pid exists (EPERM: it exists but belongs to someone else). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Serves tool calls on a local socket (a named pipe on Windows) to clients that present the token. */
export async function startIpcServer(opts: {
  path: string;
  token: string;
  onToolCall: ToolHandler;
  /** A connection that had called tools closed: its copilot ended. */
  onClientGone?: (client: number) => void;
  /** The path belongs to this process alone: bind it directly, without the takeover rename (and its longer temp name). */
  exclusive?: boolean;
}): Promise<net.Server> {
  const isPipe = process.platform === "win32";
  if (!isPipe) {
    const existing = lstatOrUndefined(opts.path);
    if (existing && !existing.isSocket()) {
      throw new Error(`Refusing to replace ${opts.path}: it exists and is not a unix socket.`);
    }
  }

  const server = net.createServer((sock) => {
    let authed = false;
    let rejected = false;
    let preAuthBytes = 0;
    let called = false;
    let panel = false;
    const client = ++clients;
    const decoder = new LineDecoder();
    /** Writes one message to the client, if the socket is still open. */
    const send = (m: IpcServerMsg) => {
      if (!sock.destroyed && sock.writable) sock.write(encodeLine(m));
    };
    /** Drops a client that did not authenticate in time. */
    const onAuthTimeout = () => sock.destroy();
    sock.setTimeout(AUTH_TIMEOUT_MS, onAuthTimeout);
    sock.on("error", () => {});
    sock.on("close", () => {
      if (called) opts.onClientGone?.(client);
    });
    sock.on("data", (chunk) => {
      if (rejected || sock.destroyed) return;
      if (!authed) {
        preAuthBytes += chunk.length;
        if (preAuthBytes > MAX_PREAUTH_BYTES) {
          sock.destroy();
          return;
        }
      }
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
            panel = msg.panel === true;
            sock.setTimeout(0);
            sock.off("timeout", onAuthTimeout);
            send({ type: "auth.ok" });
            continue;
          }
          rejected = true;
          send({ type: "auth.error", message: t("ipc.invalidToken") });
          sock.end();
          return;
        }
        if (msg.type === "tool.call" && typeof msg.id === "number" && typeof msg.name === "string") {
          const { id, name } = msg;
          const args = typeof msg.args === "object" && msg.args !== null && !Array.isArray(msg.args) ? msg.args : {};
          called = true;
          void Promise.resolve()
            .then(() => opts.onToolCall(name, args, client, panel))
            .catch((e: unknown): ToolResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
            .then((result) => send({ type: "tool.result", id, result }));
        }
      }
    });
  });

  if (isPipe) {
    await listen(server, opts.path);
    return server;
  }
  if (opts.exclusive) {
    fs.rmSync(opts.path, { force: true });
    await listen(server, opts.path);
    fs.chmodSync(opts.path, 0o600);
    return server;
  }

  // Bind on a private temp path, then atomically rename into place. libuv unlinks the
  // bound path on close, so binding the temp name keeps it from deleting a newer hub's socket.
  const tmpPath = `${opts.path}.${process.pid}`;
  fs.rmSync(tmpPath, { force: true });
  await listen(server, tmpPath);
  let ours: fs.Stats;
  try {
    fs.chmodSync(tmpPath, 0o600);
    // Newest hub takes over (e.g. multiple Chrome profiles): a live socket is replaced too.
    fs.renameSync(tmpPath, opts.path);
    ours = fs.lstatSync(opts.path);
  } catch (e) {
    server.close();
    throw e;
  }

  const close = server.close.bind(server);
  server.close = (cb?: (err?: Error) => void) => {
    try {
      const now = lstatOrUndefined(opts.path);
      if (now && now.ino === ours.ino && now.dev === ours.dev) fs.unlinkSync(opts.path);
    } catch {
      /* best effort */
    }
    return close(cb);
  };
  return server;
}

/** Promise form of `server.listen` that rejects when the path cannot be bound. */
function listen(server: net.Server, path: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
}
