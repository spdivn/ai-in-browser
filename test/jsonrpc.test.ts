import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { JsonRpcPeer, RpcError } from "../host/src/jsonrpc";
import { LineDecoder } from "../host/src/ndjson";

function pair() {
  const toPeer = new PassThrough();
  const fromPeer = new PassThrough();
  const peer = new JsonRpcPeer(toPeer, fromPeer);
  const sent: any[] = [];
  const dec = new LineDecoder();
  fromPeer.on("data", (c) => dec.push(c).forEach((l) => sent.push(JSON.parse(l))));
  const deliver = (m: object) => toPeer.write(JSON.stringify(m) + "\n");
  const tick = () => new Promise((r) => setTimeout(r, 10));
  return { peer, sent, deliver, tick };
}

describe("LineDecoder", () => {
  it("splits lines across chunks and skips blanks", () => {
    const d = new LineDecoder();
    expect(d.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(d.push(":2}\n\n")).toEqual(['{"b":2}']);
  });

  it("decodes multi-byte UTF-8 split across chunks", () => {
    const d = new LineDecoder();
    const buf = Buffer.from('{"t":"è"}\n', "utf8");
    expect(d.push(buf.subarray(0, 7))).toEqual([]);
    const lines = d.push(buf.subarray(7));
    expect(JSON.parse(lines[0]).t).toBe("è");
  });
});

describe("JsonRpcPeer", () => {
  it("sends requests and resolves responses", async () => {
    const { peer, sent, deliver, tick } = pair();
    const p = peer.request("ping", { x: 1 });
    await tick();
    expect(sent[0]).toEqual({ jsonrpc: "2.0", id: 1, method: "ping", params: { x: 1 } });
    deliver({ jsonrpc: "2.0", id: 1, result: "pong" });
    await expect(p).resolves.toBe("pong");
  });

  it("rejects on error responses", async () => {
    const { peer, deliver } = pair();
    const p = peer.request("x", {});
    deliver({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "boom" } });
    await expect(p).rejects.toThrow("boom");
  });

  it("answers incoming requests and reports method-not-found", async () => {
    const { peer, sent, deliver, tick } = pair();
    peer.onRequest = async (method) => {
      if (method === "add") return 3;
      throw new RpcError(-32601, "nope");
    };
    deliver({ jsonrpc: "2.0", id: 7, method: "add", params: {} });
    deliver({ jsonrpc: "2.0", id: 8, method: "other", params: {} });
    await tick();
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 7, result: 3 });
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 8, error: { code: -32601, message: "nope" } });
  });

  it("dispatches notifications and rejects pending on close", async () => {
    const { peer, deliver, tick } = pair();
    const got: unknown[] = [];
    peer.onNotification = (m, p) => got.push([m, p]);
    deliver({ jsonrpc: "2.0", method: "note", params: { a: 1 } });
    await tick();
    expect(got).toEqual([["note", { a: 1 }]]);
    const p = peer.request("never", {});
    peer.close(new Error("closed"));
    await expect(p).rejects.toThrow("closed");
  });

  it("rejects pending requests when output emits an error", async () => {
    const output = new PassThrough();
    const peer = new JsonRpcPeer(new PassThrough(), output);
    const p = peer.request("x", {});
    output.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    await expect(p).rejects.toThrow("EPIPE");
  });

  it("survives throwing handlers and keeps processing", async () => {
    const { peer, sent, deliver, tick } = pair();
    const got: string[] = [];
    peer.onNotification = (m) => {
      got.push(m);
      if (m === "bad") throw new Error("handler boom");
    };
    peer.onRequest = ((m: string) => {
      if (m === "sync") throw new Error("sync boom");
      return Promise.resolve("ok");
    }) as any;
    deliver({ jsonrpc: "2.0", method: "bad", params: {} });
    deliver({ jsonrpc: "2.0", id: 1, method: "sync", params: {} });
    deliver({ jsonrpc: "2.0", method: "good", params: {} });
    deliver({ jsonrpc: "2.0", id: 2, method: "fine", params: {} });
    await tick();
    expect(got).toEqual(["bad", "good"]);
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "sync boom" } });
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 2, result: "ok" });
  });
});
