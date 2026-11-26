import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { AcpSession } from "../host/src/acp-session";
import { LineDecoder } from "../host/src/ndjson";

function fakeAgent() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough(), kill: vi.fn() });
  const received: any[] = [];
  const dec = new LineDecoder();
  let promptId: number | undefined;
  const reply = (m: object) => stdout.write(JSON.stringify(m) + "\n");
  stdin.on("data", (c) => {
    for (const line of dec.push(c)) {
      const msg = JSON.parse(line);
      received.push(msg);
      if (msg.method === "initialize") reply({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
      if (msg.method === "session/new") reply({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } });
      if (msg.method === "session/prompt") {
        promptId = msg.id;
        reply({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ciao" } } } });
        reply({ jsonrpc: "2.0", id: 99, method: "session/request_permission", params: { sessionId: "s1", toolCall: { title: "Run ls" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } });
      }
      if (msg.id === 99 && msg.result) reply({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
    }
  });
  return { proc, received };
}

describe("AcpSession", () => {
  it("initializes, creates a session, streams updates and relays permissions", async () => {
    const { proc, received } = fakeAgent();
    const spawnFn = vi.fn(() => proc);
    const updates: unknown[] = [];
    const onPermission = vi.fn(async () => "allow");
    const s = new AcpSession("/bin/copilot", { onUpdate: (u) => updates.push(u), onPermission, onExit: vi.fn() }, spawnFn as any);

    await s.start("/tmp");
    expect(spawnFn).toHaveBeenCalledWith("/bin/copilot", ["--acp", "--allow-tool", "copilot-in-browser"], expect.objectContaining({ cwd: "/tmp" }));
    expect(received.find((m) => m.method === "session/new").params).toEqual({ cwd: "/tmp", mcpServers: [] });

    const stop = await s.prompt([{ type: "text", text: "hi" }]);
    expect(stop).toBe("end_turn");
    expect(updates).toEqual([{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ciao" } }]);
    expect(onPermission).toHaveBeenCalledWith({ title: "Run ls", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
    expect(received.find((m) => m.id === 99).result).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
  });

  it("returns cancelled outcome when permission is refused", async () => {
    const { proc, received } = fakeAgent();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp");
    void s.prompt([{ type: "text", text: "hi" }]).catch(() => {});
    await new Promise((r) => setTimeout(r, 20));
    expect(received.find((m) => m.id === 99).result).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("sends session/cancel and reports unexpected exit", async () => {
    const { proc, received } = fakeAgent();
    const onExit = vi.fn();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onExit }, (() => proc) as any);
    await s.start("/tmp");
    s.cancel();
    await new Promise((r) => setTimeout(r, 10));
    expect(received.at(-1)).toEqual({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } });
    proc.emit("exit", 1);
    expect(onExit).toHaveBeenCalledWith(1);
  });

  it("rejects prompt without a session", async () => {
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onExit: () => {} });
    await expect(s.prompt([])).rejects.toThrow("Nessuna sessione attiva");
  });
});
