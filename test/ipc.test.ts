import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolResult } from "../shared/protocol";
import { setHostLang } from "../host/src/i18n";
import { HubClient } from "../host/src/ipc-client";
import { removeStaleSockets, startIpcServer, type ToolHandler } from "../host/src/ipc-server";
import { hubSocketPath, socketPath } from "../host/src/paths";

setHostLang("en");

type Tracked = { server: net.Server; conns: Set<net.Socket>; total: () => number };

const servers: Tracked[] = [];
const dirs: string[] = [];
const clients: HubClient[] = [];

const tmpSock = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cib-"));
  dirs.push(dir);
  return path.join(dir, "hub.sock");
};

const ok: ToolHandler = async () => ({ ok: true, content: [] });

async function start(p: string, onToolCall: ToolHandler = ok, token = "t"): Promise<Tracked> {
  const server = await startIpcServer({ path: p, token, onToolCall });
  const conns = new Set<net.Socket>();
  let total = 0;
  server.on("connection", (s) => {
    total++;
    conns.add(s);
    s.on("close", () => conns.delete(s));
  });
  const t = { server, conns, total: () => total };
  servers.push(t);
  return t;
}

async function stop(t: Tracked): Promise<void> {
  for (const s of t.conns) s.destroy();
  if (t.server.listening) await new Promise<void>((r) => t.server.close(() => r()));
}

const client = (p: string, token = "t") => {
  const c = new HubClient(p, token);
  clients.push(c);
  return c;
};

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met");
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Raw authenticated connection that collects server lines. */
async function rawAuthed(p: string, token = "t") {
  const s = net.createConnection(p);
  const lines: unknown[] = [];
  let buf = "";
  let closed = false;
  s.on("data", (c) => {
    buf += c.toString();
    const parts = buf.split("\n");
    buf = parts.pop() ?? "";
    for (const l of parts) if (l) lines.push(JSON.parse(l));
  });
  s.on("error", () => {});
  s.on("close", () => (closed = true));
  await new Promise<void>((r) => s.once("connect", () => r()));
  s.write(JSON.stringify({ type: "auth", token }) + "\n");
  await until(() => lines.length > 0);
  expect(lines[0]).toEqual({ type: "auth.ok" });
  return { s, lines, isClosed: () => closed };
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const t of servers.splice(0)) await stop(t);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("socketPath", () => {
  it("uses a named pipe on Windows and a file elsewhere", () => {
    expect(socketPath("win32", "C:\\Users\\a", "a")).toBe("\\\\.\\pipe\\copilot-in-browser-a");
    expect(socketPath("linux", "/home/a", "a")).toBe("/home/a/.copilot-in-browser/hub.sock");
  });

  it("gives each hub its own socket, so two browsers do not share one", () => {
    expect(hubSocketPath(42, "win32", "C:\\Users\\a", "a")).toBe("\\\\.\\pipe\\copilot-in-browser-a-42");
    expect(hubSocketPath(42, "linux", "/home/a", "a")).toBe("/home/a/.copilot-in-browser/hub-42.sock");
  });
});

describe("removeStaleSockets", () => {
  it("removes only the private sockets of hubs that are gone", () => {
    const dir = path.dirname(tmpSock());
    for (const f of ["hub-1.sock", "hub-2.sock", "hub.sock", "hub-x.sock", "token"]) fs.writeFileSync(path.join(dir, f), "");
    removeStaleSockets(dir, (pid) => pid === 2);
    expect(fs.readdirSync(dir).sort()).toEqual(["hub-2.sock", "hub-x.sock", "hub.sock", "token"]);
  });
});

describe("IPC", () => {
  it("forwards tool calls after token auth", async () => {
    const p = tmpSock();
    await start(p, async (name, args) => ({ ok: true, content: [{ type: "text", text: `${name}:${JSON.stringify(args)}` }] }), "secret");
    const r = await client(p, "secret").call("browser_tabs_list", { a: 1 });
    expect(r).toEqual({ ok: true, content: [{ type: "text", text: 'browser_tabs_list:{"a":1}' }] });
  });

  it("rejects a wrong token", async () => {
    const p = tmpSock();
    await start(p, ok, "secret");
    const r = await client(p, "wrong").call("browser_tabs_list", {});
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("invalid token");
  });

  it("reports not connected when no hub is listening", async () => {
    const r = await client(tmpSock()).call("browser_tabs_list", {});
    expect(r).toEqual({ ok: false, error: expect.stringContaining("Browser not connected: open Chrome with the AI Pilot extension enabled.") });
  });

  it("converts handler exceptions into tool errors, including sync throws", async () => {
    const p = tmpSock();
    await start(p, async () => {
      throw new Error("kaboom");
    });
    expect(await client(p).call("x", {})).toEqual({ ok: false, error: "kaboom" });

    const p2 = tmpSock();
    await start(p2, (() => {
      throw new Error("sync kaboom");
    }) as ToolHandler);
    expect(await client(p2).call("x", {})).toEqual({ ok: false, error: "sync kaboom" });
  });

  it("shares one connection between parallel calls and close() releases it", async () => {
    const p = tmpSock();
    const t = await start(p);
    const c = client(p);
    const rs = await Promise.all([c.call("a", {}), c.call("b", {}), c.call("c", {})]);
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(t.total()).toBe(1);
    c.close();
    await until(() => t.conns.size === 0);
  });

  it("rejects pending calls when the hub closes the socket", async () => {
    const p = tmpSock();
    const t = await start(p, () => new Promise<ToolResult>(() => {}));
    const pending = client(p).call("hang", {});
    await until(() => t.conns.size === 1);
    await stop(t);
    expect(await pending).toEqual({ ok: false, error: "Connection to the browser lost." });
  });

  it("numbers the clients and says when one that called a tool goes away", async () => {
    const p = tmpSock();
    const seen: number[] = [];
    const gone: number[] = [];
    const server = await startIpcServer({
      path: p,
      token: "t",
      onToolCall: async (_n, _a, from) => (seen.push(from), { ok: true, content: [] }),
      onClientGone: (from) => gone.push(from),
    });
    servers.push({ server, conns: new Set(), total: () => 0 });
    const [a, b] = [client(p), client(p)];
    await a.call("x", {});
    await a.call("x", {});
    await b.call("x", {});
    expect(new Set(seen).size).toBe(2);
    a.close();
    await until(() => gone.length === 1);
    expect(gone).toEqual([seen[0]]);
    // A connection that never authenticated is nobody.
    const raw = net.createConnection(p, () => raw.end("{}\n"));
    raw.resume();
    await new Promise((r) => raw.on("close", r));
    b.close();
    await until(() => gone.length === 2);
    expect(gone[1]).toBe(seen[2]);
  });

  it("says whether a call comes from the panel's own copilot", async () => {
    const p = tmpSock();
    const seen: boolean[] = [];
    await start(p, async (_n, _a, _c, panel) => (seen.push(panel), { ok: true, content: [] }));
    const mine = new HubClient(p, "t", true);
    clients.push(mine);
    await mine.call("x", {});
    await client(p).call("x", {});
    expect(seen).toEqual([true, false]);
  });

  it("reconnects after the hub restarts", async () => {
    const p = tmpSock();
    const c = client(p);
    const t1 = await start(p);
    expect((await c.call("x", {})).ok).toBe(true);
    await stop(t1);
    // Let the client observe the disconnect, as it would during a real restart.
    await new Promise((r) => setTimeout(r, 50));
    await start(p);
    expect((await c.call("x", {})).ok).toBe(true);
  });
});

describe("IPC socket file", () => {
  it("refuses to replace a non-socket file", async () => {
    const p = tmpSock();
    fs.writeFileSync(p, "keep me");
    await expect(startIpcServer({ path: p, token: "t", onToolCall: ok })).rejects.toThrow(/not a unix socket/);
    expect(fs.readFileSync(p, "utf8")).toBe("keep me");
  });

  it("newest hub takes over and the old hub's close leaves its socket alone", async () => {
    const p = tmpSock();
    const old = await start(p);
    await start(p);
    await stop(old);
    expect(fs.lstatSync(p).isSocket()).toBe(true);
    expect((await client(p).call("x", {})).ok).toBe(true);
  });

  it("removes its own socket file on close", async () => {
    const p = tmpSock();
    await stop(await start(p));
    expect(fs.existsSync(p)).toBe(false);
  });
});

describe("IPC robustness", () => {
  it("ignores an invalid tool.call and keeps the connection usable", async () => {
    const p = tmpSock();
    await start(p);
    const { s, lines, isClosed } = await rawAuthed(p);
    s.write(JSON.stringify({ type: "tool.call", id: "x", name: 1 }) + "\n");
    await new Promise((r) => setTimeout(r, 100));
    expect(isClosed()).toBe(false);
    expect(lines).toHaveLength(1);
    s.write(JSON.stringify({ type: "tool.call", id: 7, name: "ok", args: {} }) + "\n");
    await until(() => lines.length === 2);
    expect(lines[1]).toEqual({ type: "tool.result", id: 7, result: { ok: true, content: [] } });
    s.destroy();
  });

  it("drops connections sending non-object JSON and keeps serving others", async () => {
    const p = tmpSock();
    await start(p);
    for (const payload of ["null\n", "42\n", "not json\n"]) {
      const s = net.createConnection(p, () => s.write(payload));
      s.on("error", () => {});
      await new Promise((r) => s.on("close", r));
    }
    const { s, isClosed } = await rawAuthed(p);
    s.write("42\n");
    await until(isClosed);
    expect((await client(p).call("x", {})).ok).toBe(true);
  });

  it("drops unauthenticated connections that buffer too much", async () => {
    const p = tmpSock();
    await start(p);
    const s = net.createConnection(p, () => s.write("x".repeat(70 * 1024)));
    s.on("error", () => {});
    await new Promise((r) => s.on("close", r));
  });
});
