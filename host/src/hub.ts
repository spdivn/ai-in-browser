import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { SOCKET_ENV } from "../../shared/constants";
import type { ExtToHub } from "../../shared/protocol";
import { APP_VERSION } from "../../shared/version";
import { AcpSession } from "./acp-session";
import { Hub } from "./hub-core";
import { mergePath } from "./install-lib";
import { appendLog } from "./log";
import { removeStaleSockets, startIpcServer } from "./ipc-server";
import { NativeDecoder } from "./native-codec";
import { makeNativeSender } from "./native-send";
import { appDir, configPath, hubSocketPath, logPath, socketPath, tokenPath } from "./paths";

/** Appends a timestamped line to the hub log file. */
function log(...parts: unknown[]): void {
  appendLog(logPath(), `[${new Date().toISOString()}] ${parts.map(String).join(" ")}\n`);
}

const send = makeNativeSender((frame) => process.stdout.write(frame), log);

let hub: Hub | undefined;
let ipc: net.Server | undefined;
let ownIpc: net.Server | undefined;
let closing = false;

/** Stops Copilot and the local socket, then exits the process; only the first call does anything. */
function close(code = 0): void {
  if (closing) return;
  closing = true;
  try {
    hub?.shutdown();
    ipc?.close();
    ownIpc?.close();
  } catch (e) {
    log("shutdown error", e);
  }
  process.exit(code);
}

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => close(0));
process.stdout.on("error", (e) => {
  log("stdout error", e);
  close(1);
});
process.on("uncaughtException", (e) => {
  log("fatal", e);
  close(1);
});
process.on("unhandledRejection", (e) => log("fatal", e));

/** Entry point of the native host: reads the config, starts the tool socket and relays messages between Chrome and Copilot. */
async function main(): Promise<void> {
  fs.mkdirSync(appDir(), { recursive: true, mode: 0o700 });
  let copilotPath = "copilot";
  let setupPath: string | undefined;
  let token = "";
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(), "utf8")) ?? {};
    copilotPath = cfg.copilotPath ?? copilotPath;
    setupPath = typeof cfg.path === "string" ? cfg.path : undefined;
  } catch (e) {
    log("config error", e);
  }
  // Chrome starts hosts with a minimal PATH: copilot may be a node script, and its hooks/MCP servers
  // (e.g. a preToolUse hook in ~/.local/bin) need the user's PATH captured by `npm run setup`.
  process.env.PATH = mergePath(path.delimiter, [path.dirname(process.execPath), setupPath, process.env.PATH]);
  try {
    token = fs.readFileSync(tokenPath(), "utf8").trim();
  } catch (e) {
    log("token error", e);
  }

  const h = new Hub(send, (events) => new AcpSession(copilotPath, events), os.homedir());
  hub = h;

  if (token) {
    const serve = (p: string, exclusive = false) =>
      startIpcServer({ path: p, token, exclusive, onToolCall: (n, a, c, panel) => h.callTool(n, a, c, panel), onClientGone: (c) => h.clientGone(c) });
    // Shared socket: the terminal's copilot reaches the newest hub (the last browser started).
    try {
      ipc = await serve(socketPath());
      ipc.on("error", (e) => log("ipc error", e));
    } catch (e) {
      log("ipc error", e);
    }
    // Private socket: with several browsers open, this hub's panel keeps driving this browser.
    removeStaleSockets(appDir());
    try {
      const own = hubSocketPath(process.pid);
      ownIpc = await serve(own, true);
      ownIpc.on("error", (e) => log("ipc error", e));
      process.env[SOCKET_ENV] = own;
    } catch (e) {
      log("ipc error", e);
    }
  }

  let decoder = new NativeDecoder();
  process.stdin.on("data", (chunk: Buffer) => {
    let msgs: unknown[];
    try {
      msgs = decoder.push(chunk);
    } catch (e) {
      log("decode error", e);
      decoder = new NativeDecoder();
      return;
    }
    for (const msg of msgs) h.handle(msg as ExtToHub).catch((e) => log("handle error", e));
  });
  process.stdin.on("end", () => close(0));

  h.hello(APP_VERSION);
  log(`hub started pid=${process.pid}`);
}

main().catch((e) => {
  log("fatal", e);
  close(1);
});
