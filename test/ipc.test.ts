import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { HubClient, NOT_CONNECTED } from "../host/src/ipc-client";
import { startIpcServer } from "../host/src/ipc-server";
import { socketPath } from "../host/src/paths";

let server: net.Server | undefined;
const tmpSock = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cib-")), "hub.sock");

afterEach(() => server?.close());

describe("socketPath", () => {
  it("uses a named pipe on Windows and a file elsewhere", () => {
    expect(socketPath("win32", "C:\\Users\\a", "a")).toBe("\\\\.\\pipe\\copilot-in-browser-a");
    expect(socketPath("linux", "/home/a", "a")).toBe("/home/a/.copilot-in-browser/hub.sock");
  });
});

describe("IPC", () => {
  it("forwards tool calls after token auth", async () => {
    const p = tmpSock();
    server = await startIpcServer({
      path: p,
      token: "secret",
      onToolCall: async (name, args) => ({ ok: true, content: [{ type: "text", text: `${name}:${JSON.stringify(args)}` }] }),
    });
    const client = new HubClient(p, "secret");
    const r = await client.call("browser_tabs_list", { a: 1 });
    expect(r).toEqual({ ok: true, content: [{ type: "text", text: 'browser_tabs_list:{"a":1}' }] });
    client.close();
  });

  it("rejects a wrong token", async () => {
    const p = tmpSock();
    server = await startIpcServer({ path: p, token: "secret", onToolCall: async () => ({ ok: true, content: [] }) });
    const r = await new HubClient(p, "wrong").call("browser_tabs_list", {});
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("invalid token");
  });

  it("reports not connected when no hub is listening", async () => {
    const r = await new HubClient(tmpSock(), "secret").call("browser_tabs_list", {});
    expect(r).toEqual({ ok: false, error: expect.stringContaining(NOT_CONNECTED) });
  });

  it("converts handler exceptions into tool errors", async () => {
    const p = tmpSock();
    server = await startIpcServer({ path: p, token: "t", onToolCall: async () => { throw new Error("kaboom"); } });
    const client = new HubClient(p, "t");
    expect(await client.call("x", {})).toEqual({ ok: false, error: "kaboom" });
    client.close();
  });
});

describe("IPC robustness", () => {
  it("survives malformed messages and keeps serving", async () => {
    const { createConnection } = await import("node:net");
    const p = tmpSock();
    server = await startIpcServer({ path: p, token: "t", onToolCall: async () => ({ ok: true, content: [] }) });
    for (const payload of ["null\n", "42\n", "not json\n"]) {
      await new Promise<void>((resolve) => {
        const s = createConnection(p, () => s.write(payload));
        s.resume();
        s.on("error", () => resolve());
        s.on("close", () => resolve());
      });
    }
    await new Promise<void>((resolve) => {
      const s = createConnection(p, () => {
        s.write(JSON.stringify({ type: "auth", token: "t" }) + "\n");
        s.write("null\n");
        s.write(JSON.stringify({ type: "tool.call", id: "x", name: 1 }) + "\n");
      });
      s.resume();
      s.on("error", () => resolve());
      s.on("close", () => resolve());
    });
    const client = new HubClient(p, "t");
    expect(await client.call("x", {})).toEqual({ ok: true, content: [] });
    client.close();
  });
});
