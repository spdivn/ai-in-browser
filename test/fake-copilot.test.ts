import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
let home: string;
let proc: ChildProcessWithoutNullStreams;
let nextId = 1;
const waiting = new Map<number, (msg: any) => void>();
let updates: any[];

function request(method: string, params: unknown = {}): Promise<any> {
  const id = nextId++;
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return new Promise((resolve) => waiting.set(id, resolve));
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "fake-copilot-"));
  const server = { type: "local", command: process.execPath, args: [path.join(root, "test", "mcp-stub.mjs")], tools: ["*"] };
  fs.writeFileSync(path.join(home, "mcp-config.json"), JSON.stringify({ mcpServers: { "copilot-in-browser": server } }));
  proc = spawn(process.execPath, [path.join(root, "e2e", "fake-copilot.mjs")], { env: { ...process.env, COPILOT_HOME: home } });
  updates = [];
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.method === "session/update") updates.push(msg.params.update);
    else waiting.get(msg.id)?.(msg);
  });
});

afterEach(() => {
  proc.kill();
  fs.rmSync(home, { recursive: true, force: true });
});

const prompt = (text: string) => request("session/prompt", { sessionId: "fake-session", prompt: [{ type: "text", text }] });
const answer = () =>
  updates
    .filter((u) => u.sessionUpdate === "agent_message_chunk")
    .map((u) => u.content.text)
    .join("");

describe("fake copilot", () => {
  it("handshakes with one model and rejects unknown methods", async () => {
    expect((await request("initialize", { protocolVersion: 1 })).result.protocolVersion).toBe(1);
    const created = (await request("session/new", { cwd: home, mcpServers: [] })).result;
    expect(created.sessionId).toBe("fake-session");
    expect(created.models.availableModels[0].modelId).toBe("fake-model");
    expect((await request("session/load", { sessionId: "other" })).error.code).toBe(-32002);
    expect((await request("session/fork", {})).error.code).toBe(-32601);
  });

  it("echoes free text", async () => {
    expect((await prompt("ciao")).result.stopReason).toBe("end_turn");
    expect(answer()).toBe("ECHO ciao");
  });

  it("runs steps through MCP, resolving $refs, and stops at the first error", async () => {
    const steps = [
      { tool: "browser_find", args: { query: "Invia" }, as: "btn" },
      { tool: "browser_click", args: { ref: "$btn" } },
      { tool: "browser_fail" },
      { tool: "browser_click", args: { ref: "e1" } },
    ];
    expect((await prompt(JSON.stringify(steps))).result.stopReason).toBe("end_turn");
    expect(JSON.parse(answer().replace(/^RESULT /, ""))).toEqual([
      { ok: true, text: 'button "Invia" [e7]' },
      { ok: true, text: "clicked e7" },
      { ok: false, text: "boom" },
    ]);
    expect(updates.filter((u) => u.sessionUpdate === "tool_call").map((u) => u.title)).toEqual(["browser_find", "browser_click", "browser_fail"]);
  }, 20_000);
});
