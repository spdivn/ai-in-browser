import { describe, expect, it, vi } from "vitest";
import type { AcpEvents } from "../host/src/acp-session";
import { Hub, type SessionLike } from "../host/src/hub-core";
import type { HubToExt } from "../shared/protocol";

function setup(overrides: Partial<SessionLike> = {}) {
  const sent: HubToExt[] = [];
  let events!: AcpEvents;
  const session: SessionLike = {
    start: vi.fn(async () => {}),
    prompt: vi.fn(async () => "end_turn"),
    cancel: vi.fn(),
    stop: vi.fn(),
    ...overrides,
  };
  const hub = new Hub((m) => sent.push(m), (e) => ((events = e), session), "/home/u");
  return { hub, sent, session, events: () => events };
}

describe("Hub", () => {
  it("starts a session in the default cwd and reports status", async () => {
    const { hub, sent, session } = setup();
    await hub.handle({ type: "session.start", cwd: "  " });
    expect(session.start).toHaveBeenCalledWith("/home/u");
    expect(sent).toEqual([{ type: "status", copilot: "starting" }, { type: "status", copilot: "ready" }]);
  });

  it("explains a missing copilot binary", async () => {
    const { hub, sent } = setup({ start: vi.fn(async () => { throw new Error("spawn copilot ENOENT"); }) });
    await hub.handle({ type: "session.start" });
    expect(sent.at(-1)).toEqual({ type: "status", copilot: "error", message: expect.stringContaining("non trovato") });
  });

  it("explains missing authentication", async () => {
    const { hub, sent } = setup({ start: vi.fn(async () => { throw new Error("Authentication required"); }) });
    await hub.handle({ type: "session.start" });
    expect(sent.at(-1)).toEqual({ type: "status", copilot: "error", message: expect.stringContaining("copilot login") });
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
    void events().onPermission({ title: "Run ls", options: [] }, ac.signal).then(() => (settled = true));
    const req = sent.at(-1) as Extract<HubToExt, { type: "permission.request" }>;
    ac.abort();
    await hub.handle({ type: "permission.reply", requestId: req.requestId, optionId: "allow" });
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it("fails pending tool calls on shutdown", async () => {
    const { hub, session } = setup();
    const p = hub.callTool("browser_tabs_list", {});
    hub.shutdown();
    await expect(p).resolves.toEqual({ ok: false, error: "Hub terminato" });
    expect(session.stop).toHaveBeenCalled();
  });
});
