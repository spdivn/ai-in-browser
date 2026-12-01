import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { AcpSession, BROWSER_ONLY_TOOLS, EXCLUDED_TOOLS, parseAgentMode, parseSessions } from "../host/src/acp-session";
import { LineDecoder } from "../host/src/ndjson";
import { setHostLang } from "../host/src/i18n";

setHostLang("en");

function fakeAgent(opts: { permId?: number; newError?: boolean; holdPrompt?: boolean; rawInput?: unknown } = {}) {
  const permId = opts.permId ?? 99;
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
      if (msg.method === "session/new" && !opts.newError)
        reply({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s1", update: { sessionUpdate: "available_commands_update", availableCommands: [{ name: "usage", description: "U" }] } },
        });
      if (msg.method === "session/new")
        reply(
          opts.newError
            ? { jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } }
            : {
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  sessionId: "s1",
                  models: {
                    currentModelId: "m1",
                    availableModels: [
                      { modelId: "auto", name: "Auto", description: "Let Copilot pick" },
                      { modelId: "auto", name: "Auto" },
                      { modelId: "m1", name: "Model 1", description: "Versatile" },
                    ],
                  },
                },
              },
        );
      if (msg.method === "session/load") {
        // The agent replays the history before answering.
        reply({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "prima" } } },
        });
        reply({ jsonrpc: "2.0", id: msg.id, result: { models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "Model 1" }] } } });
      }
      if (msg.method === "session/set_model") reply({ jsonrpc: "2.0", id: msg.id, result: {} });
      if (msg.method === "session/prompt") {
        promptId = msg.id;
        if (opts.holdPrompt) continue;
        reply({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Info: Disabled tools: bash, view" } } },
        });
        reply({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ciao" } } },
        });
        reply({
          jsonrpc: "2.0",
          id: permId,
          method: "session/request_permission",
          params: {
            sessionId: "s1",
            toolCall: { title: "Run ls", rawInput: opts.rawInput },
            options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
          },
        });
      }
      if (msg.id === permId && msg.result && !msg.method) reply({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
    }
  });
  return { proc, received };
}

const cancelQuestion = async () => ({ action: "cancel" as const });

describe("AcpSession", () => {
  it("initializes, creates a session, streams updates and relays permissions", async () => {
    const { proc, received } = fakeAgent();
    const spawnFn = vi.fn(() => proc);
    const updates: unknown[] = [];
    const onPermission = vi.fn(async () => "allow");
    const s = new AcpSession("/bin/copilot", { onUpdate: (u) => updates.push(u), onPermission, onQuestion: cancelQuestion, onExit: vi.fn() }, spawnFn as any);

    await s.start("/tmp");
    expect(s.id()).toBe("s1");
    expect(spawnFn).toHaveBeenCalledWith(
      "/bin/copilot",
      ["--acp", "--allow-tool", "copilot-in-browser", "--excluded-tools", ...EXCLUDED_TOOLS],
      expect.objectContaining({ cwd: "/tmp" }),
    );
    // Every local tool of the CLI reference, Windows shells and the patch tool of some models included.
    const local = ["apply_patch", "create", "edit", "view", "glob", "grep", "rg", "lsp", "task", "skill"];
    for (const shell of ["bash", "powershell"]) local.push(shell, `read_${shell}`, `stop_${shell}`, `list_${shell}`, `write_${shell}`);
    expect(EXCLUDED_TOOLS).toEqual(expect.arrayContaining(local));
    // Without a clientInfo Copilot treats the session as automation, not as a person's.
    expect(received.find((m) => m.method === "initialize").params.clientInfo).toMatchObject({ name: "copilot-in-browser" });
    expect(s.models()).toEqual({
      current: "m1",
      available: [
        { id: "auto", name: "Auto", description: "Let Copilot pick" },
        { id: "m1", name: "Model 1", description: "Versatile" },
      ],
    });
    expect(received.some((m) => m.method === "session/set_model")).toBe(false);
    expect(received.find((m) => m.method === "session/new").params).toEqual({ cwd: "/tmp", mcpServers: [] });

    const stop = await s.prompt([{ type: "text", text: "hi" }]);
    expect(stop).toBe("end_turn");
    expect(updates).toEqual([
      { sessionUpdate: "available_commands_update", availableCommands: [{ name: "usage", description: "U" }] },
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ciao" } },
    ]);
    expect(onPermission).toHaveBeenCalledWith(
      { title: "Run ls", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] },
      expect.any(AbortSignal),
    );
    expect(received.find((m) => m.id === 99).result).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
  });

  it("applies a preferred model if available and switches model on request", async () => {
    const { proc, received } = fakeAgent();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp", "auto");
    expect(received.find((m) => m.method === "session/set_model").params).toEqual({ sessionId: "s1", modelId: "auto" });
    expect(s.models()?.current).toBe("auto");
    await s.setModel("m1");
    expect(received.filter((m) => m.method === "session/set_model").at(-1).params).toEqual({ sessionId: "s1", modelId: "m1" });
    expect(s.models()?.current).toBe("m1");
  });

  it("resumes a previous session with session/load, relaying the replayed history", async () => {
    const { proc, received } = fakeAgent();
    const updates: unknown[] = [];
    const s = new AcpSession(
      "c",
      { onUpdate: (u) => updates.push(u), onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} },
      (() => proc) as any,
    );
    await s.start("/tmp", undefined, "old");
    expect(received.find((m) => m.method === "session/load").params).toEqual({ sessionId: "old", cwd: "/tmp", mcpServers: [] });
    expect(received.some((m) => m.method === "session/new")).toBe(false);
    expect(updates).toEqual([{ sessionUpdate: "user_message_chunk", content: { type: "text", text: "prima" } }]);
    expect(s.id()).toBe("old");
    expect(s.models()?.current).toBe("m1");
  });

  it("ignores an unknown preferred model", async () => {
    const { proc, received } = fakeAgent();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp", "gone");
    expect(received.some((m) => m.method === "session/set_model")).toBe(false);
    expect(s.models()?.current).toBe("m1");
  });

  it("marks its copilot as the panel's and shows what a permission is asked for", async () => {
    // A bidirectional override could make the arguments read as something else.
    const { proc } = fakeAgent({ rawInput: { project: "DEMO", title: "a\u202Eb", body: "x".repeat(30_000) } });
    const spawnFn = vi.fn((_command: string, _args: string[], _options: { env: NodeJS.ProcessEnv }) => proc);
    const asked: { title: string; detail?: string }[] = [];
    const onPermission = async (req: { title: string; detail?: string }) => (asked.push(req), null);
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission, onQuestion: cancelQuestion, onExit: () => {} }, spawnFn as any);
    await s.start("/tmp");
    void s.prompt([{ type: "text", text: "hi" }]).catch(() => {});
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(spawnFn.mock.calls[0]![2].env.CIB_PANEL).toBe("1");
    expect(spawnFn.mock.calls[0]![2].env.CIB_LANG).toBe("en");
    const { detail } = asked[0]!;
    expect(detail).toContain('"project": "DEMO"');
    expect(detail).toContain('"a\\u202eb"');
    expect(detail!.length).toBeLessThan(21_000);
    expect(detail).toMatch(/\d+ characters omitted\)$/);
  });

  it("returns cancelled outcome when permission is refused", async () => {
    const { proc, received } = fakeAgent();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp");
    void s.prompt([{ type: "text", text: "hi" }]).catch(() => {});
    await new Promise((r) => setTimeout(r, 20));
    expect(received.find((m) => m.id === 99).result).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("sends session/cancel and reports unexpected exit", async () => {
    const { proc, received } = fakeAgent();
    const onExit = vi.fn();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit }, (() => proc) as any);
    await s.start("/tmp");
    s.cancel();
    await new Promise((r) => setTimeout(r, 10));
    expect(received.at(-1)).toEqual({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } });
    proc.emit("exit", 1);
    expect(onExit).toHaveBeenCalledWith(1, undefined);
  });

  it("rejects a pending prompt when the process exits, with the stderr tail", async () => {
    const { proc } = fakeAgent({ holdPrompt: true });
    const onExit = vi.fn();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit }, (() => proc) as any);
    await s.start("/tmp");
    const p = s.prompt([{ type: "text", text: "hi" }]);
    proc.stderr.write("x".repeat(5000) + "fatal: boom\n");
    await new Promise((r) => setTimeout(r, 10));
    proc.emit("exit", 2);
    await expect(p).rejects.toThrow(/copilot exited \(code 2\): x+fatal: boom$/);
    expect(onExit).toHaveBeenCalledWith(2, expect.stringMatching(/fatal: boom$/));
    expect(onExit.mock.calls[0][1].length).toBeLessThanOrEqual(4096);
  });

  it("stop() kills the process and does not report onExit", async () => {
    const { proc } = fakeAgent();
    const onExit = vi.fn();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit }, (() => proc) as any);
    await s.start("/tmp");
    s.stop();
    expect(proc.kill).toHaveBeenCalled();
    proc.emit("exit", null);
    expect(onExit).not.toHaveBeenCalled();
    await expect(s.prompt([])).rejects.toThrow("No active session");
  });

  it("kills the process and rejects start when session/new fails", async () => {
    const { proc } = fakeAgent({ newError: true });
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} }, (() => proc) as any);
    await expect(s.start("/tmp")).rejects.toThrow("Authentication required");
    expect(proc.kill).toHaveBeenCalled();
  });

  it("handles a permission request with id 0", async () => {
    const { proc, received } = fakeAgent({ permId: 0 });
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => "allow", onQuestion: cancelQuestion, onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp");
    await expect(s.prompt([{ type: "text", text: "hi" }])).resolves.toBe("end_turn");
    expect(received.find((m) => m.id === 0 && !m.method).result).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
  });

  it("answers a pending permission as cancelled on cancel()", async () => {
    const { proc, received } = fakeAgent();
    let signal: AbortSignal | undefined;
    const onPermission = vi.fn((_req: unknown, sig: AbortSignal) => ((signal = sig), new Promise<string | null>(() => {})));
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission, onQuestion: cancelQuestion, onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp");
    void s.prompt([{ type: "text", text: "hi" }]).catch(() => {});
    await new Promise((r) => setTimeout(r, 10));
    expect(onPermission).toHaveBeenCalled();
    s.cancel();
    await new Promise((r) => setTimeout(r, 10));
    expect(signal?.aborted).toBe(true);
    expect(received.find((m) => m.id === 99 && !m.method).result).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("answers a pending permission as cancelled when the process exits", async () => {
    const { proc, received } = fakeAgent();
    const s = new AcpSession(
      "c",
      { onUpdate: () => {}, onPermission: () => new Promise(() => {}), onQuestion: cancelQuestion, onExit: () => {} },
      (() => proc) as any,
    );
    await s.start("/tmp");
    const p = s.prompt([{ type: "text", text: "hi" }]);
    await new Promise((r) => setTimeout(r, 10));
    proc.emit("error", new Error("spawn EPIPE"));
    await expect(p).rejects.toThrow("spawn EPIPE");
    await new Promise((r) => setTimeout(r, 10));
    expect(received.find((m) => m.id === 99 && !m.method).result).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("uses a single shell command and taskkill on Windows", async () => {
    const { proc } = fakeAgent();
    (proc as any).pid = 42;
    const killer = Object.assign(new EventEmitter(), {});
    const spawnFn = vi.fn((cmd: string) => (cmd === "taskkill" ? killer : proc));
    const s = new AcpSession(
      "C:\\Program Files\\copilot.cmd",
      { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} },
      spawnFn as any,
      "win32",
    );
    await s.start("C:\\");
    expect(spawnFn).toHaveBeenCalledWith(
      `"C:\\Program Files\\copilot.cmd" --acp --allow-tool copilot-in-browser --excluded-tools ${EXCLUDED_TOOLS.join(" ")}`,
      [],
      expect.objectContaining({ shell: true }),
    );
    s.stop();
    expect(spawnFn).toHaveBeenLastCalledWith("taskkill", ["/pid", "42", "/T", "/F"], expect.anything());
    expect(proc.kill).not.toHaveBeenCalled();
  });

  it("rejects prompt without a session", async () => {
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} });
    await expect(s.prompt([])).rejects.toThrow("No active session");
  });

  it("reads the reasoning effort and sets it, selecting the model first when a fresh session refuses", async () => {
    const options = [{ id: "reasoning_effort", currentValue: "medium", options: [{ value: "medium" }, { value: "high" }] }];
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const proc = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough(), kill: vi.fn() });
    const methods: string[] = [];
    const dec = new LineDecoder();
    let modelSet = false;
    stdin.on("data", (c) => {
      for (const line of dec.push(c)) {
        const msg = JSON.parse(line);
        methods.push(msg.method);
        if (msg.method === "session/set_model") modelSet = true;
        const result =
          msg.method === "session/new"
            ? { sessionId: "s1", configOptions: options, models: { currentModelId: "m1", availableModels: [{ modelId: "m1" }] } }
            : {};
        const refused = msg.method === "session/set_config_option" && !modelSet;
        stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...(refused ? { error: { code: -32603, message: "does not support" } } : { result }) }) + "\n",
        );
      }
    });
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onQuestion: cancelQuestion, onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp");
    expect(s.effort()).toEqual({ current: "medium", available: ["medium", "high"] });
    await s.setEffort("max");
    expect(methods).not.toContain("session/set_config_option");
    await s.setEffort("high");
    expect(methods.slice(2)).toEqual(["session/set_config_option", "session/set_model", "session/set_config_option"]);
    expect(s.effort()?.current).toBe("high");
  });
});

describe("config options and saved sessions", () => {
  const mode = (value: string) => `https://agentclientprotocol.com/protocol/session-modes#${value}`;

  it("offers agent and plan, never autopilot", () => {
    const options = [{ id: "mode", currentValue: mode("plan"), options: ["agent", "plan", "autopilot"].map((m) => ({ value: mode(m) })) }];
    expect(parseAgentMode(options)).toEqual({ current: "plan", available: ["agent", "plan"] });
  });

  it("lists sessions newest first, without the panel's hidden notes", () => {
    const list = parseSessions({
      sessions: [
        { sessionId: "a", title: "vecchia", updatedAt: "2026-01-01T00:00:00Z", cwd: "/x" },
        { sessionId: "b", title: "nuova\n[Nota dell'interfaccia]", updatedAt: "2026-02-01T00:00:00Z" },
      ],
    });
    expect(list.map((s) => [s.id, s.title])).toEqual([
      ["b", "nuova"],
      ["a", "vecchia"],
    ]);
  });

  it("allows only this extension's tools in a browser-only session", () => {
    expect(BROWSER_ONLY_TOOLS).toContain("copilot-in-browser-browser_click");
    expect(BROWSER_ONLY_TOOLS.filter((n) => !n.startsWith("copilot-in-browser-"))).toEqual(["ask_user"]);
  });
});

describe("start options", () => {
  it("passes only known context tiers and agent names to the command line", async () => {
    const spawnFn = vi.fn(() => {
      throw new Error("stop here");
    });
    const s = new AcpSession(
      "/bin/copilot",
      { onUpdate: vi.fn(), onPermission: vi.fn(), onQuestion: vi.fn(), onExit: vi.fn() } as any,
      spawnFn as any,
      "linux",
    );
    await s.start("/tmp", undefined, undefined, { contextTier: "default", agent: "qa:review" }).catch(() => {});
    await s.start("/tmp", undefined, undefined, { contextTier: "x" as any, agent: "x; rm -rf /" }).catch(() => {});
    const args = (spawnFn.mock.calls as unknown as [string, string[]][]).map((c) => c[1]);
    expect(args[0]!.slice(0, 7)).toEqual(["--acp", "--allow-tool", "copilot-in-browser", "--context", "default", "--agent", "qa:review"]);
    expect(args[1]![3]).toBe("--excluded-tools");
  });

  it("an opened folder turns on only the read-only file tools", async () => {
    const spawnFn = vi.fn(() => {
      throw new Error("stop here");
    });
    const s = new AcpSession(
      "/bin/copilot",
      { onUpdate: vi.fn(), onPermission: vi.fn(), onQuestion: vi.fn(), onExit: vi.fn() } as any,
      spawnFn as any,
      "linux",
    );
    await s.start("/tmp", undefined, undefined, { readFiles: true }).catch(() => {});
    await s.start("/tmp", undefined, undefined, { readFiles: true, browserOnly: true }).catch(() => {});
    const [excluded, available] = (spawnFn.mock.calls as unknown as [string, string[]][]).map((c) => c[1]);
    for (const name of ["view", "grep", "glob", "rg"]) expect(excluded).not.toContain(name);
    for (const name of ["bash", "create", "edit", "apply_patch", "write_bash"]) expect(excluded).toContain(name);
    expect(available!.slice(available!.indexOf("--available-tools"))).toEqual(expect.arrayContaining(["view", "grep", "glob"]));
    expect(available).not.toContain("edit");
  });
});
