import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AcpEvents } from "../host/src/acp-session";
import { Hub, TOOL_CALL_TIMEOUT_MS, type SessionLike } from "../host/src/hub-core";
import { getHostLang, setHostLang } from "../host/src/i18n";
import type { HubToExt } from "../shared/protocol";

setHostLang("en");

function setup(overrides: Partial<SessionLike> = {}, deliver: (m: HubToExt) => boolean = () => true) {
  const sent: HubToExt[] = [];
  let events!: AcpEvents;
  const session: SessionLike = {
    start: vi.fn(async () => {}),
    prompt: vi.fn(async () => "end_turn"),
    cancel: vi.fn(),
    stop: vi.fn(),
    models: vi.fn(() => undefined),
    id: vi.fn(() => undefined),
    setModel: vi.fn(async () => {}),
    effort: vi.fn(() => undefined),
    setEffort: vi.fn(async () => {}),
    ...overrides,
  };
  const hub = new Hub(
    (m) => (sent.push(m), deliver(m)),
    (e) => ((events = e), session),
    "/home/u",
  );
  return { hub, sent, session, events: () => events };
}

describe("Hub", () => {
  it("turns Copilot's command list into a filtered commands message and refuses blocked commands", async () => {
    const { hub, sent, session, events } = setup();
    events().onUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "usage", description: "Usage" },
        { name: "model", description: "Model", input: { hint: "model" } },
        { name: "allow-all", description: "All", input: { hint: "[on|off]" } },
        { description: "no name" },
      ],
    });
    expect(sent.at(-1)).toEqual({
      type: "commands",
      commands: [
        { name: "usage", description: "Usage" },
        { name: "model", description: "Model", hint: "model" },
      ],
    });
    await hub.handle({ type: "prompt", blocks: [{ type: "text", text: "  /allow-all on" }] });
    expect(session.prompt).not.toHaveBeenCalled();
    expect(sent.at(-1)).toEqual({ type: "prompt.error", message: "Command not available in the panel: /allow-all" });
    await hub.handle({ type: "prompt", blocks: [{ type: "text", text: "/usage" }] });
    expect(session.prompt).toHaveBeenCalled();
  });

  it("reports the reasoning effort, applies the preferred one and follows the model's changes", async () => {
    const effort = { current: "high", available: ["low", "high"] };
    const { hub, sent, session, events } = setup({ effort: vi.fn(() => effort) });
    await hub.handle({ type: "session.start", effort: "high" });
    expect(session.setEffort).toHaveBeenCalledWith("high");
    expect(sent).toContainEqual({ type: "effort", ...effort });
    await hub.handle({ type: "effort.set", value: "low" });
    expect(session.setEffort).toHaveBeenLastCalledWith("low");
    // A model without it announces options with no reasoning_effort: the selector goes away.
    events().onUpdate({ sessionUpdate: "config_option_update", configOptions: [{ id: "model", currentValue: "m", options: [] }] });
    expect(sent.at(-1)).toEqual({ type: "effort", current: "", available: [] });
  });

  it("says nothing about a prompt that a new session replaced", async () => {
    let fail!: (e: Error) => void;
    const { hub, sent } = setup({ prompt: vi.fn(() => new Promise<string>((_, reject) => (fail = reject))) });
    const prompted = hub.handle({ type: "prompt", blocks: [{ type: "text", text: "hi" }] });
    const restarted = hub.handle({ type: "session.start" });
    // Stopping the old process rejects its prompt: the new chat must not show that as its own error.
    fail(new Error("copilot arrestato"));
    await Promise.all([prompted, restarted]);
    expect(sent.some((m) => m.type === "prompt.error")).toBe(false);
  });

  it("starts a session in the default cwd and reports status", async () => {
    const { hub, sent, session } = setup();
    await hub.handle({ type: "session.start", folder: "  " });
    expect(session.start).toHaveBeenCalledWith("/home/u", undefined, undefined);
    expect(sent).toEqual([
      { type: "status", copilot: "starting" },
      { type: "status", copilot: "ready" },
    ]);
  });

  it("opens an existing folder read-only and refuses a missing one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "folder-"));
    const { hub, sent, session } = setup();
    await hub.handle({ type: "session.start", folder: dir });
    expect(session.start).toHaveBeenLastCalledWith(dir, undefined, undefined, { readFiles: true });
    expect(sent).toContainEqual({ type: "folder", path: dir });
    sent.length = 0;
    await hub.handle({ type: "session.start", folder: join(dir, "missing") });
    expect(session.start).toHaveBeenLastCalledWith("/home/u", undefined, undefined);
    expect(sent).toContainEqual({ type: "folder" });
    expect(sent.find((m) => m.type === "prompt.error")).toMatchObject({ message: expect.stringContaining("Folder not found") });
    rmSync(dir, { recursive: true });
  });

  it("passes the preferred model and reports the available models", async () => {
    const models = { current: "m1", available: [{ id: "m1", name: "Model 1" }] };
    const { hub, sent, session } = setup({ models: vi.fn(() => models) });
    await hub.handle({ type: "session.start", model: "m1" });
    expect(session.start).toHaveBeenCalledWith("/home/u", "m1", undefined);
    expect(sent.slice(-2)).toEqual([
      { type: "models", ...models },
      { type: "status", copilot: "ready" },
    ]);

    await hub.handle({ type: "model.set", modelId: "m1" });
    expect(session.setModel).toHaveBeenCalledWith("m1");
    expect(sent.at(-1)).toEqual({ type: "models", ...models });
  });

  it("resumes a chat and reports the session id before ready", async () => {
    const { hub, sent, session } = setup({ id: vi.fn(() => "old") });
    await hub.handle({ type: "session.start", resumeId: "old" });
    expect(session.start).toHaveBeenCalledWith("/home/u", undefined, "old");
    expect(sent.slice(-2)).toEqual([
      { type: "session.info", sessionId: "old" },
      { type: "status", copilot: "ready" },
    ]);
  });

  it("reports a failed model switch", async () => {
    const { hub, sent } = setup({
      setModel: vi.fn(async () => {
        throw new Error("nope");
      }),
    });
    await hub.handle({ type: "model.set", modelId: "x" });
    expect(sent.at(-1)).toEqual({ type: "prompt.error", message: "Could not change the model: nope" });
  });

  it("explains a missing copilot binary", async () => {
    const { hub, sent } = setup({
      start: vi.fn(async () => {
        throw new Error("spawn copilot ENOENT");
      }),
    });
    await hub.handle({ type: "session.start" });
    expect(sent.at(-1)).toEqual({ type: "status", copilot: "error", message: expect.stringContaining("not found") });
  });

  it("explains missing authentication", async () => {
    const { hub, sent } = setup({
      start: vi.fn(async () => {
        throw new Error("Authentication required");
      }),
    });
    await hub.handle({ type: "session.start" });
    expect(sent.at(-1)).toEqual({ type: "status", copilot: "error", message: expect.stringContaining("copilot login") });
  });

  it("does not report errors from a superseded session.start", async () => {
    let rejectFirst!: (e: Error) => void;
    const start = vi
      .fn<SessionLike["start"]>()
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectFirst = reject)))
      .mockImplementationOnce(async () => rejectFirst(new Error("stopped")));
    const { hub, sent } = setup({ start });
    await Promise.all([hub.handle({ type: "session.start" }), hub.handle({ type: "session.start" })]);
    expect(sent).toEqual([
      { type: "status", copilot: "starting" },
      { type: "status", copilot: "starting" },
      { type: "status", copilot: "ready" },
    ]);
  });

  it("drops the data of replayed images too big for the browser", async () => {
    const { hub, sent, events } = setup();
    await hub.handle({ type: "session.start" });
    const img = (data: string) => ({ sessionUpdate: "user_message_chunk", content: { type: "image", mimeType: "image/png", data } });
    events().onUpdate(img("AQID"));
    events().onUpdate(img("A".repeat(800_000)));
    expect(sent.slice(-2)).toEqual([
      { type: "session.update", update: img("AQID") },
      { type: "session.update", update: { sessionUpdate: "user_message_chunk", content: { type: "image", mimeType: "image/png" } } },
    ]);
  });

  it("reports prompt completion and errors", async () => {
    const { hub, sent, session } = setup();
    await hub.handle({ type: "prompt", blocks: [{ type: "text", text: "hi" }] });
    expect(sent.at(-1)).toEqual({ type: "prompt.done", stopReason: "end_turn" });
    (session.prompt as any).mockRejectedValueOnce(new Error("bad"));
    await hub.handle({ type: "prompt", blocks: [] });
    expect(sent.at(-1)).toEqual({ type: "prompt.error", message: "bad" });
  });

  it("round-trips tool calls through the extension", async () => {
    const { hub, sent } = setup();
    const p = hub.callTool("browser_click", { ref: "e1" });
    const call = sent.at(-1) as Extract<HubToExt, { type: "tool.call" }>;
    expect(call).toMatchObject({ type: "tool.call", name: "browser_click", args: { ref: "e1" } });
    await hub.handle({ type: "tool.result", callId: call.callId, result: { ok: true, content: [] } });
    await expect(p).resolves.toEqual({ ok: true, content: [] });
  });

  it("tells the extension which terminal client called, and when it left", async () => {
    const { hub, sent } = setup();
    void hub.callTool("browser_mock", {}, 4);
    expect(sent.at(-1)).toMatchObject({ type: "tool.call", client: 4 });
    expect(sent.at(-1)).not.toHaveProperty("panel");
    void hub.callTool("browser_click", {}, 5, true);
    expect(sent.at(-1)).toMatchObject({ type: "tool.call", client: 5, panel: true });
    hub.clientGone(4);
    expect(sent.at(-1)).toEqual({ type: "client.gone", client: 4 });
    hub.shutdown();
  });

  it("passes the arguments of a permission request on", () => {
    const { hub, sent, events } = setup();
    void events().onPermission({ title: "create_issue", options: [], detail: "{}" }, new AbortController().signal);
    expect(sent.at(-1)).toMatchObject({ type: "permission.request", title: "create_issue", detail: "{}" });
    hub.shutdown();
  });

  it("round-trips ACP permission requests", async () => {
    const { hub, sent, events } = setup();
    const p = events().onPermission({ title: "Run ls", options: [] }, new AbortController().signal);
    const req = sent.at(-1) as Extract<HubToExt, { type: "permission.request" }>;
    expect(req).toMatchObject({ type: "permission.request", title: "Run ls" });
    await hub.handle({ type: "permission.reply", requestId: req.requestId, optionId: "allow" });
    await expect(p).resolves.toBe("allow");
  });

  it("drops an aborted permission request and ignores the late reply", async () => {
    const { hub, sent, events } = setup();
    const ac = new AbortController();
    let settled = false;
    void events()
      .onPermission({ title: "Run ls", options: [] }, ac.signal)
      .then(() => (settled = true));
    const req = sent.at(-1) as Extract<HubToExt, { type: "permission.request" }>;
    ac.abort();
    expect(sent.at(-1)).toEqual({ type: "permission.cancelled", requestId: req.requestId });
    await hub.handle({ type: "permission.reply", requestId: req.requestId, optionId: "allow" });
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it("round-trips questions and cancels the undeliverable or aborted ones", async () => {
    const { hub, sent, events } = setup();
    const question = { message: "Quale?", fields: [] };
    const p = events().onQuestion(question, new AbortController().signal);
    const req = sent.at(-1) as Extract<HubToExt, { type: "question.request" }>;
    expect(req).toMatchObject({ type: "question.request", question });
    await hub.handle({ type: "question.reply", requestId: req.requestId, answer: { action: "decline" } });
    await expect(p).resolves.toEqual({ action: "decline" });

    const ac = new AbortController();
    void events().onQuestion(question, ac.signal);
    const second = sent.at(-1) as Extract<HubToExt, { type: "question.request" }>;
    ac.abort();
    expect(sent.at(-1)).toEqual({ type: "question.cancelled", requestId: second.requestId });

    const deaf = setup({}, (m) => m.type !== "question.request");
    await expect(deaf.events().onQuestion(question, new AbortController().signal)).resolves.toEqual({ action: "cancel" });
  });

  it("answers null when a permission request cannot be delivered", async () => {
    const { events } = setup({}, (m) => m.type !== "permission.request");
    await expect(events().onPermission({ title: "x", options: [] }, new AbortController().signal)).resolves.toBeNull();
  });

  it("fails a tool call that cannot be delivered and ignores a later result", async () => {
    const { hub, sent } = setup({}, (m) => m.type !== "tool.call");
    await expect(hub.callTool("browser_type", { text: "x" })).resolves.toEqual({ ok: false, error: "Tool arguments too large" });
    const call = sent.at(-1) as Extract<HubToExt, { type: "tool.call" }>;
    await hub.handle({ type: "tool.result", callId: call.callId, result: { ok: true, content: [] } });
  });

  it("times out a tool call the extension never answers", async () => {
    vi.useFakeTimers();
    try {
      const { hub, sent } = setup();
      const p = hub.callTool("browser_click", { ref: "e1" });
      const call = sent.at(-1) as Extract<HubToExt, { type: "tool.call" }>;
      vi.advanceTimersByTime(TOOL_CALL_TIMEOUT_MS);
      await expect(p).resolves.toEqual({ ok: false, error: expect.stringContaining("Timeout") });
      await hub.handle({ type: "tool.result", callId: call.callId, result: { ok: true, content: [] } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails pending tool calls on shutdown", async () => {
    const { hub, session } = setup();
    const p = hub.callTool("browser_tabs_list", {});
    hub.shutdown();
    await expect(p).resolves.toEqual({ ok: false, error: "Hub stopped" });
    expect(session.stop).toHaveBeenCalled();
  });
});

describe("Hub lang", () => {
  it("speaks the language the extension sets and ignores unknown ones", async () => {
    const { hub, sent } = setup();
    try {
      await hub.handle({ type: "lang", value: "it" });
      await hub.handle({ type: "prompt", blocks: [{ type: "text", text: "/allow-all" }] });
      expect(sent.at(-1)).toEqual({ type: "prompt.error", message: "Comando non disponibile nel pannello: /allow-all" });
      await hub.handle({ type: "lang", value: "fr" } as never);
      expect(getHostLang()).toBe("it");
      await hub.handle({ type: "lang", value: "en" });
      await hub.handle({ type: "prompt", blocks: [{ type: "text", text: "/allow-all" }] });
      expect(sent.at(-1)).toEqual({ type: "prompt.error", message: "Command not available in the panel: /allow-all" });
    } finally {
      setHostLang("en");
    }
  });
});

describe("Hub.hello", () => {
  it("announces its version before the idle status", () => {
    const { hub, sent } = setup();
    hub.hello("1.2.3");
    expect(sent).toEqual([
      { type: "host.info", version: "1.2.3" },
      { type: "status", copilot: "idle" },
    ]);
  });
});

describe("context usage and start options", () => {
  it("forwards Copilot's usage figures and passes only the options asked for", async () => {
    const { hub, sent, session, events } = setup();
    events().onUpdate({ sessionUpdate: "usage_update", used: 10, size: 100 });
    events().onUpdate({ sessionUpdate: "usage_update", used: 1, size: 0 });
    expect(sent).toEqual([{ type: "usage", used: 10, size: 100 }]);
    await hub.handle({ type: "session.start", contextTier: "long_context", agent: "qa" });
    expect(session.start).toHaveBeenLastCalledWith("/home/u", undefined, undefined, { contextTier: "long_context", agent: "qa" });
  });
});
