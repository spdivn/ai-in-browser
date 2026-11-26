import { describe, expect, it, vi } from "vitest";
import { NativeDecoder } from "../host/src/native-codec";
import { MAX_NATIVE_MESSAGE, makeNativeSender } from "../host/src/native-send";

function setup() {
  const frames: Buffer[] = [];
  const send = makeNativeSender((f) => frames.push(f), vi.fn());
  const decoded = () => frames.flatMap((f) => new NativeDecoder().push(f));
  return { send, frames, decoded };
}

const big = "x".repeat(MAX_NATIVE_MESSAGE);

describe("makeNativeSender", () => {
  it("writes framed messages", () => {
    const { send, decoded } = setup();
    expect(send({ type: "status", copilot: "idle" })).toBe(true);
    expect(decoded()).toEqual([{ type: "status", copilot: "idle" }]);
  });

  it("replaces an oversized session.update with a notice", () => {
    const { send, decoded } = setup();
    expect(send({ type: "session.update", update: { sessionUpdate: "agent_message_chunk", text: big } })).toBe(true);
    expect(decoded()).toEqual([{ type: "session.update", update: { sessionUpdate: "notice", text: expect.any(String) } }]);
  });

  it("drops other oversized messages and reports it", () => {
    const { send, frames } = setup();
    expect(send({ type: "tool.call", callId: "t1", name: "browser_type", args: { text: big } })).toBe(false);
    expect(frames).toEqual([]);
  });
});
