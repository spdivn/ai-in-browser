import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ExtToHub, HubToExt } from "../../shared/protocol";
import { AcpSession } from "./acp-session";
import { Hub } from "./hub-core";
import { startIpcServer } from "./ipc-server";
import { NativeDecoder, encodeNative } from "./native-codec";
import { appDir, configPath, logPath, socketPath, tokenPath } from "./paths";

// Chrome rejects host→browser messages larger than 1 MB.
const MAX_NATIVE_MESSAGE = 1_000_000;

function log(...parts: unknown[]): void {
  try {
    fs.appendFileSync(logPath(), `[${new Date().toISOString()}] ${parts.map(String).join(" ")}\n`);
  } catch {
    /* logging must never crash the host */
  }
}

function send(msg: HubToExt): void {
  let frame = encodeNative(msg);
  if (frame.length > MAX_NATIVE_MESSAGE) {
    frame = encodeNative({ type: "session.update", update: { sessionUpdate: "notice", text: "Aggiornamento troppo grande per il browser: omesso." } });
  }
  process.stdout.write(frame);
}

async function main(): Promise<void> {
  fs.mkdirSync(appDir(), { recursive: true, mode: 0o700 });
  // Chrome starts hosts with a minimal PATH; copilot may be a node script.
  process.env.PATH = [path.dirname(process.execPath), process.env.PATH ?? ""].join(path.delimiter);

  let copilotPath = "copilot";
  let token = "";
  try {
    copilotPath = JSON.parse(fs.readFileSync(configPath(), "utf8")).copilotPath ?? copilotPath;
    token = fs.readFileSync(tokenPath(), "utf8").trim();
  } catch (e) {
    log("config error", e);
  }

  const hub = new Hub(send, (events) => new AcpSession(copilotPath, events), os.homedir());

  let ipc: net.Server | undefined;
  if (token) {
    try {
      ipc = await startIpcServer({ path: socketPath(), token, onToolCall: (n, a) => hub.callTool(n, a) });
    } catch (e) {
      log("ipc error", e);
    }
  }

  const decoder = new NativeDecoder();
  process.stdin.on("data", (chunk: Buffer) => {
    for (const msg of decoder.push(chunk)) hub.handle(msg as ExtToHub).catch((e) => log("handle error", e));
  });
  process.stdin.on("end", () => {
    hub.shutdown();
    ipc?.close();
    process.exit(0);
  });

  send({ type: "status", copilot: "idle" });
  log("hub started");
}

main().catch((e) => {
  log("fatal", e);
  process.exit(1);
});
