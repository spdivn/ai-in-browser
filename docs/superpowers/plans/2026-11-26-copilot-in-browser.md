# Copilot in Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Estensione Chromium MV3 con side panel che chatta con GitHub Copilot CLI (via ACP) e permette a Copilot (side panel o terminale) di leggere/controllare le tab tramite un server MCP.

**Architecture:** Il service worker apre una porta Native Messaging verso un "hub" Node. L'hub avvia `copilot --acp` (JSON-RPC su stdio) e ascolta su un socket locale autenticato da token. Il server MCP `browser-mcp` (registrato in `~/.copilot/mcp-config.json`) inoltra le chiamate tool all'hub → service worker, che applica i permessi ed esegue i tool con `chrome.scripting`/`chrome.debugger`.

**Tech Stack:** TypeScript, esbuild (bundle host + estensione), Vitest + happy-dom, `@modelcontextprotocol/sdk`, `zod`, Node ≥ 20, Chrome ≥ 116.

**Fatti verificati (Copilot CLI 1.0.116):** `copilot --acp` risponde a `initialize` (protocolVersion 1) e `session/new {cwd, mcpServers: []}`, emette notifiche `session/update`. `~/.copilot/mcp-config.json` usa `{ "mcpServers": { "<nome>": { "type": "local", "command", "args", "tools": ["*"] } } }`.

---

## Struttura file

```
copilot-in-browser/
  package.json  tsconfig.json  vitest.config.ts  .gitignore  README.md
  scripts/build.mjs                    # esbuild: host + estensione
  shared/constants.ts                  # HOST_NAME, MCP_SERVER_NAME
  shared/protocol.ts                   # messaggi ext↔hub e IPC
  shared/tools.ts                      # metadati tool browser_* (nome, kind, parametri)
  host/src/native-codec.ts             # frame Native Messaging (uint32 LE + JSON)
  host/src/ndjson.ts                   # JSON delimitato da newline
  host/src/jsonrpc.ts                  # peer JSON-RPC 2.0 su stream
  host/src/paths.ts                    # percorsi ~/.copilot-in-browser, socket
  host/src/ipc-server.ts               # lato hub del socket
  host/src/ipc-client.ts               # lato browser-mcp del socket
  host/src/acp-session.ts              # processo `copilot --acp`
  host/src/hub-core.ts                 # logica hub testabile
  host/src/native-send.ts              # framing stdout con limite 1 MB
  host/src/hub.ts                      # entry hub (stdio Native Messaging)
  host/src/mcp-helpers.ts              # ToolSpec→zod, ToolResult→MCP
  host/src/browser-mcp.ts              # entry server MCP stdio
  host/src/install-lib.ts              # funzioni pure installer
  host/src/install.ts                  # entry installer
  extension/static/manifest.json  sidepanel.html  sidepanel.css  icon.png
  extension/src/messages.ts            # messaggi service worker ↔ side panel
  extension/src/background/permissions.ts
  extension/src/background/page-scripts.ts   # funzioni iniettate nelle pagine
  extension/src/background/tool-executor.ts
  extension/src/background/service-worker.ts
  extension/src/sidepanel/markdown.ts
  extension/src/sidepanel/updates.ts
  extension/src/sidepanel/sidepanel.ts
  test/*.test.ts  test/fixtures/form.html
```

---

### Task 1: Scaffold progetto e tipi condivisi

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `scripts/build.mjs`, `shared/constants.ts`, `shared/protocol.ts`, `shared/tools.ts`

- [ ] **Step 1: Creare `package.json`**

```json
{
  "name": "copilot-in-browser",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "node scripts/build.mjs",
    "install-host": "node scripts/build.mjs && node dist/host/install.js",
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  }
}
```

- [ ] **Step 2: Installare dipendenze**

Run: `npm i @modelcontextprotocol/sdk zod@^3.25 && npm i -D typescript esbuild vitest happy-dom @types/chrome @types/node`
Expected: install senza errori.

- [ ] **Step 3: Creare `tsconfig.json`, `vitest.config.ts`, `.gitignore`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["node", "chrome"]
  },
  "include": ["shared", "host/src", "extension/src", "test"]
}
```

```ts
// vitest.config.ts
import { defineConfig } from "vitest/config";
export default defineConfig({ test: { include: ["test/**/*.test.ts"], environment: "node" } });
```

```
# .gitignore
node_modules/
dist/
```

- [ ] **Step 4: Creare `scripts/build.mjs`**

```js
import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });

await build({
  entryPoints: {
    hub: "host/src/hub.ts",
    "browser-mcp": "host/src/browser-mcp.ts",
    install: "host/src/install.ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outdir: "dist/host",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

await build({
  entryPoints: {
    "service-worker": "extension/src/background/service-worker.ts",
    sidepanel: "extension/src/sidepanel/sidepanel.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome116",
  outdir: "dist/extension",
});

await cp("extension/static", "dist/extension", { recursive: true });
console.log("Build completata: dist/host, dist/extension");
```

- [ ] **Step 5: Creare `shared/constants.ts`**

```ts
export const HOST_NAME = "com.github.copilot_in_browser";
export const MCP_SERVER_NAME = "copilot-in-browser";
```

- [ ] **Step 6: Creare `shared/protocol.ts`**

```ts
export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ToolResult = { ok: true; content: ToolContent[] } | { ok: false; error: string };

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export type PromptBlock =
  | { type: "text"; text: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; text: string } };

export interface SessionUpdate {
  sessionUpdate: string;
  [key: string]: unknown;
}

export type CopilotState = "idle" | "starting" | "ready" | "error" | "exited";

export type ExtToHub =
  | { type: "session.start"; cwd?: string }
  | { type: "prompt"; blocks: PromptBlock[] }
  | { type: "cancel" }
  | { type: "permission.reply"; requestId: number; optionId: string | null }
  | { type: "tool.result"; callId: string; result: ToolResult };

export type HubToExt =
  | { type: "status"; copilot: CopilotState; message?: string }
  | { type: "session.update"; update: SessionUpdate }
  | { type: "prompt.done"; stopReason: string }
  | { type: "prompt.error"; message: string }
  | { type: "permission.request"; requestId: number; title: string; options: PermissionOption[] }
  | { type: "permission.cancelled"; requestId: number }
  | { type: "tool.call"; callId: string; name: string; args: Record<string, unknown> };

export type IpcClientMsg =
  | { type: "auth"; token: string }
  | { type: "tool.call"; id: number; name: string; args: Record<string, unknown> };

export type IpcServerMsg =
  | { type: "auth.ok" }
  | { type: "auth.error"; message: string }
  | { type: "tool.result"; id: number; result: ToolResult };
```

- [ ] **Step 7: Creare `shared/tools.ts`**

```ts
export type ToolKind = "read" | "action";

export interface ParamSpec {
  type: "string" | "number";
  description: string;
  optional?: boolean;
  enum?: string[];
}

export interface ToolSpec {
  name: string;
  description: string;
  kind: ToolKind;
  params: Record<string, ParamSpec>;
}

export const KEYS = ["Enter", "Tab", "Escape", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"];

const ref: ParamSpec = { type: "string", description: "Element ref like e12 from browser_read_page or browser_find" };

export const TOOLS: ToolSpec[] = [
  { name: "browser_tabs_list", kind: "read", description: "List open browser tabs (id, title, url). The current target tab is marked with *.", params: {} },
  { name: "browser_tab_select", kind: "read", description: "Focus a tab and make it the target of subsequent browser_* tools.", params: { tabId: { type: "number", description: "Tab id from browser_tabs_list" } } },
  { name: "browser_get_page_text", kind: "read", description: "Return title, URL and visible text of the target tab (max 20000 chars).", params: {} },
  { name: "browser_read_page", kind: "read", description: "Return a simplified accessibility tree of the target tab. Interactive elements have refs like [e12] usable with browser_click/browser_type/browser_scroll. Refs are invalidated by the next browser_read_page.", params: {} },
  { name: "browser_find", kind: "read", description: "Find elements by visible text or CSS selector in the target tab; returns refs.", params: { query: { type: "string", description: "Visible text or CSS selector" } } },
  { name: "browser_screenshot", kind: "read", description: "JPEG screenshot of the visible area of the target tab.", params: {} },
  { name: "browser_navigate", kind: "action", description: "Navigate the target tab to a URL, or go 'back' / 'forward'.", params: { url: { type: "string", description: "Absolute URL, 'back' or 'forward'" } } },
  { name: "browser_click", kind: "action", description: "Click an element by ref.", params: { ref } },
  { name: "browser_type", kind: "action", description: "Replace the value of a text input/textarea/contenteditable element by ref, or choose a <select> option by value or visible text. Use browser_click for checkboxes, radios and buttons.", params: { ref, text: { type: "string", description: "Text to set" } } },
  { name: "browser_press_key", kind: "action", description: "Press a keyboard key in the target tab (trusted input).", params: { key: { type: "string", description: "Key name", enum: KEYS } } },
  { name: "browser_scroll", kind: "action", description: "Scroll the page up/down, or scroll an element (ref) into view.", params: { direction: { type: "string", description: "up or down", enum: ["up", "down"], optional: true }, ref: { ...ref, optional: true } } },
  { name: "browser_tab_new", kind: "action", description: "Open a new tab with a URL and make it the target.", params: { url: { type: "string", description: "Absolute URL" } } },
  { name: "browser_tab_close", kind: "action", description: "Close a tab by id.", params: { tabId: { type: "number", description: "Tab id" } } },
];

export function toolByName(name: string): ToolSpec | undefined {
  return TOOLS.find((t) => t.name === name);
}
```

- [ ] **Step 8: Verificare typecheck**

Run: `npx tsc --noEmit`
Expected: nessun output (exit 0).

- [ ] **Step 9: Commit**

```bash
git add -A && git commit -m "chore: scaffold project and shared protocol"
```

---

### Task 2: Codec Native Messaging

**Files:**
- Create: `host/src/native-codec.ts`
- Test: `test/native-codec.test.ts`

- [ ] **Step 1: Test che fallisce**

```ts
import { describe, expect, it } from "vitest";
import { NativeDecoder, encodeNative } from "../host/src/native-codec";

describe("native codec", () => {
  it("encodes with uint32 little-endian length prefix", () => {
    const frame = encodeNative({ a: "è" });
    const body = Buffer.from(JSON.stringify({ a: "è" }), "utf8");
    expect(frame.readUInt32LE(0)).toBe(body.length);
    expect(frame.subarray(4).equals(body)).toBe(true);
  });

  it("decodes frames split across chunks and multiple frames per chunk", () => {
    const all = Buffer.concat([encodeNative({ n: 1 }), encodeNative({ n: 2 })]);
    const dec = new NativeDecoder();
    expect(dec.push(all.subarray(0, 3))).toEqual([]);
    expect(dec.push(all.subarray(3, 10))).toEqual([]);
    expect(dec.push(all.subarray(10))).toEqual([{ n: 1 }, { n: 2 }]);
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/native-codec.test.ts`
Expected: FAIL (modulo `native-codec` non trovato).

- [ ] **Step 3: Implementazione**

```ts
export function encodeNative(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

export class NativeDecoder {
  private buf = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: unknown[] = [];
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + len) break;
      out.push(JSON.parse(this.buf.subarray(4, 4 + len).toString("utf8")));
      this.buf = this.buf.subarray(4 + len);
    }
    return out;
  }
}
```

- [ ] **Step 4: Verificare che passi**

Run: `npx vitest run test/native-codec.test.ts`
Expected: PASS (2 test).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(host): native messaging codec"
```

---

### Task 3: NDJSON e peer JSON-RPC

**Files:**
- Create: `host/src/ndjson.ts`, `host/src/jsonrpc.ts`
- Test: `test/jsonrpc.test.ts`

- [ ] **Step 1: Test che fallisce**

```ts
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
    expect(d.push(':2}\n\n')).toEqual(['{"b":2}']);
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
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/jsonrpc.test.ts`
Expected: FAIL (moduli non trovati).

- [ ] **Step 3: Implementare `host/src/ndjson.ts`**

```ts
export class LineDecoder {
  private buf = "";

  push(chunk: Buffer | string): string[] {
    this.buf += chunk.toString();
    const lines = this.buf.split("\n");
    this.buf = lines.pop() ?? "";
    return lines.filter((l) => l.trim().length > 0);
  }
}

export function encodeLine(msg: unknown): string {
  return JSON.stringify(msg) + "\n";
}
```

- [ ] **Step 4: Implementare `host/src/jsonrpc.ts`**

```ts
import type { Readable, Writable } from "node:stream";
import { LineDecoder, encodeLine } from "./ndjson";

export class RpcError extends Error {
  constructor(public code: number, message: string) {
    super(message);
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export class JsonRpcPeer {
  onRequest: (method: string, params: unknown) => Promise<unknown> = async (method) => {
    throw new RpcError(-32601, `Method not found: ${method}`);
  };
  onNotification: (method: string, params: unknown) => void = () => {};

  private nextId = 1;
  private pending = new Map<number, Pending>();
  private decoder = new LineDecoder();

  constructor(input: Readable, private output: Writable) {
    input.on("data", (chunk: Buffer) => this.handleChunk(chunk));
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  close(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private write(msg: unknown): void {
    if (this.output.writable) this.output.write(encodeLine(msg));
  }

  private handleChunk(chunk: Buffer): void {
    for (const line of this.decoder.push(chunk)) {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.method === "string" && msg.id !== undefined) {
        this.onRequest(msg.method, msg.params).then(
          (result) => this.write({ jsonrpc: "2.0", id: msg.id, result }),
          (e: unknown) =>
            this.write({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: e instanceof RpcError ? e.code : -32603, message: e instanceof Error ? e.message : String(e) },
            }),
        );
      } else if (typeof msg.method === "string") {
        this.onNotification(msg.method, msg.params);
      } else if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new RpcError(msg.error.code, msg.error.message));
        else p.resolve(msg.result);
      }
    }
  }
}
```

- [ ] **Step 5: Verificare che passi**

Run: `npx vitest run test/jsonrpc.test.ts`
Expected: PASS (5 test).

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(host): ndjson and JSON-RPC peer"
```

---
### Task 4: Percorsi e IPC locale autenticato

**Files:**
- Create: `host/src/paths.ts`, `host/src/ipc-server.ts`, `host/src/ipc-client.ts`
- Test: `test/ipc.test.ts`

- [ ] **Step 1: Test che fallisce**

```ts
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
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/ipc.test.ts`
Expected: FAIL (moduli non trovati).

- [ ] **Step 3: Implementare `host/src/paths.ts`**

```ts
import os from "node:os";
import path from "node:path";

export function appDir(home = os.homedir()): string {
  return path.join(home, ".copilot-in-browser");
}

export function socketPath(platform: NodeJS.Platform = process.platform, home = os.homedir(), user = os.userInfo().username): string {
  if (platform === "win32") return `\\\\.\\pipe\\copilot-in-browser-${user}`;
  return path.posix.join(home, ".copilot-in-browser", "hub.sock");
}

export const tokenPath = (home = os.homedir()) => path.join(appDir(home), "token");
export const configPath = (home = os.homedir()) => path.join(appDir(home), "config.json");
export const logPath = (home = os.homedir()) => path.join(appDir(home), "hub.log");
```

- [ ] **Step 4: Implementare `host/src/ipc-server.ts`**

```ts
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import type { IpcClientMsg, IpcServerMsg, ToolResult } from "../../shared/protocol";
import { LineDecoder, encodeLine } from "./ndjson";

export type ToolHandler = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function startIpcServer(opts: { path: string; token: string; onToolCall: ToolHandler }): Promise<net.Server> {
  const isPipe = process.platform === "win32";
  if (!isPipe) fs.rmSync(opts.path, { force: true });

  const server = net.createServer((sock) => {
    let authed = false;
    const decoder = new LineDecoder();
    const send = (m: IpcServerMsg) => {
      if (!sock.destroyed) sock.write(encodeLine(m));
    };
    sock.on("error", () => {});
    sock.on("data", (chunk) => {
      for (const line of decoder.push(chunk)) {
        let msg: IpcClientMsg;
        try {
          msg = JSON.parse(line);
        } catch {
          sock.destroy();
          return;
        }
        if (!authed) {
          if (msg.type === "auth" && tokenMatches(msg.token, opts.token)) {
            authed = true;
            send({ type: "auth.ok" });
            continue;
          }
          send({ type: "auth.error", message: "invalid token" });
          sock.end();
          return;
        }
        if (msg.type === "tool.call") {
          const { id, name, args } = msg;
          opts
            .onToolCall(name, args ?? {})
            .catch((e: unknown): ToolResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
            .then((result) => send({ type: "tool.result", id, result }));
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (!isPipe) fs.chmodSync(opts.path, 0o600);
  return server;
}
```

- [ ] **Step 5: Implementare `host/src/ipc-client.ts`**

```ts
import net from "node:net";
import type { IpcServerMsg, ToolResult } from "../../shared/protocol";
import { LineDecoder, encodeLine } from "./ndjson";

export const NOT_CONNECTED = "Browser non connesso: apri Chrome con l'estensione Copilot in Browser attiva.";
const CALL_TIMEOUT_MS = 120_000;

export class HubClient {
  private sock?: net.Socket;
  private nextId = 1;
  private pending = new Map<number, (r: ToolResult) => void>();

  constructor(private path: string, private token: string) {}

  async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    let sock: net.Socket;
    try {
      sock = await this.connect();
    } catch (e) {
      return { ok: false, error: `${NOT_CONNECTED} (${e instanceof Error ? e.message : String(e)})` };
    }
    const id = this.nextId++;
    return new Promise<ToolResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: "Timeout: il browser non ha risposto." });
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      sock.write(encodeLine({ type: "tool.call", id, name, args }));
    });
  }

  close(): void {
    this.sock?.destroy();
  }

  private connect(): Promise<net.Socket> {
    if (this.sock && !this.sock.destroyed) return Promise.resolve(this.sock);
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(this.path);
      const decoder = new LineDecoder();
      let authed = false;
      sock.on("error", (e) => {
        if (!authed) reject(e);
      });
      sock.on("connect", () => sock.write(encodeLine({ type: "auth", token: this.token })));
      sock.on("data", (chunk) => {
        for (const line of decoder.push(chunk)) {
          const msg = JSON.parse(line) as IpcServerMsg;
          if (msg.type === "auth.ok") {
            authed = true;
            this.sock = sock;
            resolve(sock);
          } else if (msg.type === "auth.error") {
            reject(new Error(msg.message));
          } else if (msg.type === "tool.result") {
            this.pending.get(msg.id)?.(msg.result);
            this.pending.delete(msg.id);
          }
        }
      });
      sock.on("close", () => {
        if (this.sock === sock) this.sock = undefined;
        for (const r of this.pending.values()) r({ ok: false, error: "Connessione al browser persa." });
        this.pending.clear();
        if (!authed) reject(new Error("connection closed"));
      });
    });
  }
}
```

- [ ] **Step 6: Verificare che passi**

Run: `npx vitest run test/ipc.test.ts`
Expected: PASS (5 test).

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat(host): token-authenticated local IPC"
```

---

### Task 5: Sessione ACP (`copilot --acp`)

**Files:**
- Create: `host/src/acp-session.ts`
- Test: `test/acp-session.test.ts`

- [ ] **Step 1: Test che fallisce**

```ts
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { AcpSession } from "../host/src/acp-session";
import { LineDecoder } from "../host/src/ndjson";

function fakeAgent(opts: { permId?: number; newError?: boolean; holdPrompt?: boolean } = {}) {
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
      if (msg.method === "session/new")
        reply(opts.newError ? { jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } } : { jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1" } });
      if (msg.method === "session/prompt") {
        promptId = msg.id;
        if (opts.holdPrompt) continue;
        reply({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ciao" } } } });
        reply({ jsonrpc: "2.0", id: permId, method: "session/request_permission", params: { sessionId: "s1", toolCall: { title: "Run ls" }, options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] } });
      }
      if (msg.id === permId && msg.result && !msg.method) reply({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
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
    expect(onPermission).toHaveBeenCalledWith({ title: "Run ls", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] }, expect.any(AbortSignal));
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
    expect(onExit).toHaveBeenCalledWith(1, undefined);
  });

  it("rejects a pending prompt when the process exits, with the stderr tail", async () => {
    const { proc } = fakeAgent({ holdPrompt: true });
    const onExit = vi.fn();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onExit }, (() => proc) as any);
    await s.start("/tmp");
    const p = s.prompt([{ type: "text", text: "hi" }]);
    proc.stderr.write("x".repeat(5000) + "fatal: boom\n");
    await new Promise((r) => setTimeout(r, 10));
    proc.emit("exit", 2);
    await expect(p).rejects.toThrow(/copilot terminato \(codice 2\): x+fatal: boom$/);
    expect(onExit).toHaveBeenCalledWith(2, expect.stringMatching(/fatal: boom$/));
    expect(onExit.mock.calls[0][1].length).toBeLessThanOrEqual(4096);
  });

  it("stop() kills the process and does not report onExit", async () => {
    const { proc } = fakeAgent();
    const onExit = vi.fn();
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onExit }, (() => proc) as any);
    await s.start("/tmp");
    s.stop();
    expect(proc.kill).toHaveBeenCalled();
    proc.emit("exit", null);
    expect(onExit).not.toHaveBeenCalled();
    await expect(s.prompt([])).rejects.toThrow("Nessuna sessione attiva");
  });

  it("kills the process and rejects start when session/new fails", async () => {
    const { proc } = fakeAgent({ newError: true });
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onExit: () => {} }, (() => proc) as any);
    await expect(s.start("/tmp")).rejects.toThrow("Authentication required");
    expect(proc.kill).toHaveBeenCalled();
  });

  it("handles a permission request with id 0", async () => {
    const { proc, received } = fakeAgent({ permId: 0 });
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => "allow", onExit: () => {} }, (() => proc) as any);
    await s.start("/tmp");
    await expect(s.prompt([{ type: "text", text: "hi" }])).resolves.toBe("end_turn");
    expect(received.find((m) => m.id === 0 && !m.method).result).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
  });

  it("answers a pending permission as cancelled on cancel()", async () => {
    const { proc, received } = fakeAgent();
    let signal: AbortSignal | undefined;
    const onPermission = vi.fn((_req: unknown, sig: AbortSignal) => ((signal = sig), new Promise<string | null>(() => {})));
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission, onExit: () => {} }, (() => proc) as any);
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
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: () => new Promise(() => {}), onExit: () => {} }, (() => proc) as any);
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
    const s = new AcpSession("C:\\Program Files\\copilot.cmd", { onUpdate: () => {}, onPermission: async () => null, onExit: () => {} }, spawnFn as any, "win32");
    await s.start("C:\\");
    expect(spawnFn).toHaveBeenCalledWith('"C:\\Program Files\\copilot.cmd" --acp --allow-tool copilot-in-browser', [], expect.objectContaining({ shell: true }));
    s.stop();
    expect(spawnFn).toHaveBeenLastCalledWith("taskkill", ["/pid", "42", "/T", "/F"], expect.anything());
    expect(proc.kill).not.toHaveBeenCalled();
  });

  it("rejects prompt without a session", async () => {
    const s = new AcpSession("c", { onUpdate: () => {}, onPermission: async () => null, onExit: () => {} });
    await expect(s.prompt([])).rejects.toThrow("Nessuna sessione attiva");
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/acp-session.test.ts`
Expected: FAIL (modulo non trovato).

- [ ] **Step 3: Implementazione**

```ts
import { spawn, type SpawnOptions } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { MCP_SERVER_NAME } from "../../shared/constants";
import type { PermissionOption, PromptBlock, SessionUpdate } from "../../shared/protocol";
import { JsonRpcPeer, RpcError } from "./jsonrpc";

export interface AcpEvents {
  onUpdate(update: SessionUpdate): void;
  /** `signal` aborts when the request is answered as cancelled without the user (cancel, exit, stop). */
  onPermission(req: { title: string; options: PermissionOption[] }, signal: AbortSignal): Promise<string | null>;
  onExit(code: number | null, stderrTail?: string): void;
}

export interface ChildLike {
  stdin: Writable | null;
  stdout: Readable | null;
  stderr?: Readable | null;
  pid?: number;
  on(event: "exit", cb: (code: number | null) => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  kill(): unknown;
}

export type SpawnLike = (cmd: string, args: string[], opts: SpawnOptions) => ChildLike;

const HANDSHAKE_TIMEOUT_MS = 30_000;
const STDERR_TAIL_BYTES = 4096;

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: nessuna risposta entro ${ms / 1000}s`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

export class AcpSession {
  private proc?: ChildLike;
  private peer?: JsonRpcPeer;
  private sessionId?: string;
  private permAborts = new Set<AbortController>();

  constructor(
    private copilotPath: string,
    private events: AcpEvents,
    private spawnFn: SpawnLike = spawn as unknown as SpawnLike,
    private platform: NodeJS.Platform = process.platform,
  ) {}

  async start(cwd: string): Promise<void> {
    this.stop();
    const args = ["--acp", "--allow-tool", MCP_SERVER_NAME];
    const isWin = this.platform === "win32";
    // Our browser tools enforce their own permissions, so Copilot must not ask again for them.
    // On Windows a .cmd shim needs a shell; pass one command string to avoid DEP0190.
    const proc = isWin
      ? this.spawnFn(`"${this.copilotPath}" ${args.join(" ")}`, [], { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env, shell: true })
      : this.spawnFn(this.copilotPath, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env });
    this.proc = proc;
    const peer = new JsonRpcPeer(proc.stdout!, proc.stdin!);
    this.peer = peer;
    const permAborts = new Set<AbortController>();
    this.permAborts = permAborts;
    let ready = false;

    let stderrTail = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });

    peer.onNotification = (method, params: any) => {
      if (method === "session/update" && params?.sessionId === this.sessionId) this.events.onUpdate(params.update);
    };
    peer.onRequest = async (method, params: any) => {
      if (method === "session/request_permission") {
        const ac = new AbortController();
        permAborts.add(ac);
        try {
          const optionId = await new Promise<string | null>((resolve, reject) => {
            ac.signal.addEventListener("abort", () => resolve(null), { once: true });
            this.events
              .onPermission({ title: params?.toolCall?.title ?? "Richiesta di permesso", options: params?.options ?? [] }, ac.signal)
              .then(resolve, reject);
          });
          return optionId ? { outcome: { outcome: "selected", optionId } } : { outcome: { outcome: "cancelled" } };
        } finally {
          permAborts.delete(ac);
        }
      }
      throw new RpcError(-32601, `Method not supported: ${method}`);
    };

    let finished = false;
    const finish = (code: number | null, err: Error) => {
      if (finished) return;
      finished = true;
      abortAll(permAborts);
      peer.close(err);
      if (this.proc === proc) {
        this.proc = undefined;
        this.peer = undefined;
        this.sessionId = undefined;
        if (ready) this.events.onExit(code, stderrTail.trim() || undefined);
      }
    };
    proc.on("error", (err) => finish(null, err));
    proc.on("exit", (code) => {
      const tail = stderrTail.trim();
      finish(code, new Error(`copilot terminato (codice ${code})${tail ? `: ${tail}` : ""}`));
    });

    try {
      await withTimeout(
        peer.request("initialize", {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        }),
        HANDSHAKE_TIMEOUT_MS,
        "initialize",
      );
      const res = await withTimeout(
        peer.request<{ sessionId: string }>("session/new", { cwd, mcpServers: [] }),
        HANDSHAKE_TIMEOUT_MS,
        "session/new",
      );
      if (this.proc !== proc) throw new Error("Sessione sostituita durante l'avvio");
      this.sessionId = res.sessionId;
      ready = true;
    } catch (e) {
      if (this.proc === proc) this.stop();
      throw e;
    }
  }

  async prompt(blocks: PromptBlock[]): Promise<string> {
    if (!this.peer || !this.sessionId) throw new Error("Nessuna sessione attiva");
    const res = await this.peer.request<{ stopReason: string }>("session/prompt", { sessionId: this.sessionId, prompt: blocks });
    return res.stopReason;
  }

  cancel(): void {
    abortAll(this.permAborts);
    if (this.peer && this.sessionId) this.peer.notify("session/cancel", { sessionId: this.sessionId });
  }

  stop(): void {
    const p = this.proc;
    const peer = this.peer;
    this.proc = undefined;
    this.peer = undefined;
    this.sessionId = undefined;
    abortAll(this.permAborts);
    peer?.close(new Error("copilot arrestato"));
    if (p) this.kill(p);
  }

  private kill(p: ChildLike): void {
    if (this.platform === "win32" && p.pid) {
      // proc.kill() would only kill the cmd.exe shell, not copilot itself.
      try {
        this.spawnFn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore" }).on("error", () => {});
      } catch {
        /* best effort */
      }
    } else {
      p.kill();
    }
  }
}

function abortAll(set: Set<AbortController>): void {
  for (const ac of set) ac.abort();
  set.clear();
}
```

- [ ] **Step 4: Verificare che passi**

Run: `npx vitest run test/acp-session.test.ts`
Expected: PASS (10 test).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(host): ACP session wrapper for copilot --acp"
```

---

### Task 6: Hub (logica + entry Native Messaging)

**Files:**
- Create: `host/src/hub-core.ts`, `host/src/native-send.ts`, `host/src/hub.ts`
- Test: `test/hub-core.test.ts`, `test/native-send.test.ts`

- [ ] **Step 1: Test che fallisce**

`test/hub-core.test.ts`:
```ts
import { describe, expect, it, vi } from "vitest";
import type { AcpEvents } from "../host/src/acp-session";
import { Hub, TOOL_CALL_TIMEOUT_MS, type SessionLike } from "../host/src/hub-core";
import type { HubToExt } from "../shared/protocol";

function setup(overrides: Partial<SessionLike> = {}, deliver: (m: HubToExt) => boolean = () => true) {
  const sent: HubToExt[] = [];
  let events!: AcpEvents;
  const session: SessionLike = {
    start: vi.fn(async () => {}),
    prompt: vi.fn(async () => "end_turn"),
    cancel: vi.fn(),
    stop: vi.fn(),
    ...overrides,
  };
  const hub = new Hub((m) => (sent.push(m), deliver(m)), (e) => ((events = e), session), "/home/u");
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

  it("does not report errors from a superseded session.start", async () => {
    let rejectFirst!: (e: Error) => void;
    const start = vi
      .fn<SessionLike["start"]>()
      .mockImplementationOnce(() => new Promise((_, reject) => (rejectFirst = reject)))
      .mockImplementationOnce(async () => rejectFirst(new Error("stopped")));
    const { hub, sent } = setup({ start });
    await Promise.all([hub.handle({ type: "session.start" }), hub.handle({ type: "session.start" })]);
    expect(sent).toEqual([{ type: "status", copilot: "starting" }, { type: "status", copilot: "starting" }, { type: "status", copilot: "ready" }]);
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
    expect(sent.at(-1)).toEqual({ type: "permission.cancelled", requestId: req.requestId });
    await hub.handle({ type: "permission.reply", requestId: req.requestId, optionId: "allow" });
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it("answers null when a permission request cannot be delivered", async () => {
    const { events } = setup({}, (m) => m.type !== "permission.request");
    await expect(events().onPermission({ title: "x", options: [] }, new AbortController().signal)).resolves.toBeNull();
  });

  it("fails a tool call that cannot be delivered and ignores a later result", async () => {
    const { hub, sent } = setup({}, (m) => m.type !== "tool.call");
    await expect(hub.callTool("browser_type", { text: "x" })).resolves.toEqual({ ok: false, error: "Argomenti del tool troppo grandi" });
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
    await expect(p).resolves.toEqual({ ok: false, error: "Hub terminato" });
    expect(session.stop).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/hub-core.test.ts`
Expected: FAIL (modulo non trovato).

- [ ] **Step 3: Implementare `host/src/hub-core.ts`**

```ts
import type { ExtToHub, HubToExt, PromptBlock, ToolResult } from "../../shared/protocol";
import type { AcpEvents } from "./acp-session";

export interface SessionLike {
  start(cwd: string): Promise<void>;
  prompt(blocks: PromptBlock[]): Promise<string>;
  cancel(): void;
  stop(): void;
}

// Longer than browser-mcp's own 120 s IPC timeout, so the client normally gives up first.
export const TOOL_CALL_TIMEOUT_MS = 130_000;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function describeStartError(e: unknown): string {
  const m = errMsg(e);
  if (/ENOENT/.test(m)) return "Copilot CLI non trovato. Reinstalla l'host con `npm run install-host`.";
  if (/auth|login|unauthori/i.test(m)) return "Copilot non autenticato: esegui `copilot login` nel terminale.";
  return m;
}

export class Hub {
  private session: SessionLike;
  private pendingTools = new Map<string, (r: ToolResult) => void>();
  private pendingPerms = new Map<number, (optionId: string | null) => void>();
  private seq = 0;
  private startGen = 0;

  constructor(
    /** Returns false when the message could not be delivered (e.g. too large). */
    private send: (m: HubToExt) => boolean,
    makeSession: (events: AcpEvents) => SessionLike,
    private defaultCwd: string,
  ) {
    this.session = makeSession({
      onUpdate: (update) => this.send({ type: "session.update", update }),
      onPermission: ({ title, options }, signal) =>
        new Promise((resolve) => {
          const requestId = ++this.seq;
          this.pendingPerms.set(requestId, resolve);
          // AcpSession already answered "cancelled" (cancel/exit/stop): drop the entry so a late reply is ignored.
          // Tell the extension to drop the card too.
          signal?.addEventListener(
            "abort",
            () => {
              if (this.pendingPerms.delete(requestId)) this.send({ type: "permission.cancelled", requestId });
            },
            { once: true },
          );
          if (!this.send({ type: "permission.request", requestId, title, options })) {
            this.pendingPerms.delete(requestId);
            resolve(null);
          }
        }),
      onExit: (code, stderrTail) =>
        this.send({ type: "status", copilot: "exited", message: `copilot terminato (codice ${code})${stderrTail ? `: ${stderrTail}` : ""}` }),
    });
  }

  async handle(msg: ExtToHub): Promise<void> {
    switch (msg.type) {
      case "session.start": {
        // A newer session.start stops the current one: the superseded start must not report anything.
        const gen = ++this.startGen;
        this.send({ type: "status", copilot: "starting" });
        try {
          await this.session.start(msg.cwd?.trim() || this.defaultCwd);
          if (gen === this.startGen) this.send({ type: "status", copilot: "ready" });
        } catch (e) {
          if (gen === this.startGen) this.send({ type: "status", copilot: "error", message: describeStartError(e) });
        }
        break;
      }
      case "prompt":
        try {
          this.send({ type: "prompt.done", stopReason: await this.session.prompt(msg.blocks) });
        } catch (e) {
          this.send({ type: "prompt.error", message: errMsg(e) });
        }
        break;
      case "cancel":
        this.session.cancel();
        break;
      case "permission.reply":
        this.pendingPerms.get(msg.requestId)?.(msg.optionId);
        this.pendingPerms.delete(msg.requestId);
        break;
      case "tool.result":
        this.pendingTools.get(msg.callId)?.(msg.result);
        this.pendingTools.delete(msg.callId);
        break;
    }
  }

  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const callId = `t${++this.seq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingTools.delete(callId)) resolve({ ok: false, error: "Timeout: l'estensione non ha risposto." });
      }, TOOL_CALL_TIMEOUT_MS);
      this.pendingTools.set(callId, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      if (!this.send({ type: "tool.call", callId, name, args })) {
        clearTimeout(timer);
        this.pendingTools.delete(callId);
        resolve({ ok: false, error: "Argomenti del tool troppo grandi" });
      }
    });
  }

  shutdown(): void {
    this.session.stop();
    for (const r of this.pendingTools.values()) r({ ok: false, error: "Hub terminato" });
    for (const r of this.pendingPerms.values()) r(null);
    this.pendingTools.clear();
    this.pendingPerms.clear();
  }
}
```

- [ ] **Step 4: Verificare che passi**

Run: `npx vitest run test/hub-core.test.ts`
Expected: PASS (12 test).

- [ ] **Step 5: Test e implementazione del framing con limite di dimensione**

`test/native-send.test.ts`:
```ts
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
```

`host/src/native-send.ts`:
```ts
import type { HubToExt } from "../../shared/protocol";
import { encodeNative } from "./native-codec";

// Chrome rejects host→browser messages larger than 1 MB.
export const MAX_NATIVE_MESSAGE = 1_000_000;

/** Returns a sender that frames messages and enforces the size cap; it returns false when the message was dropped. */
export function makeNativeSender(write: (frame: Buffer) => void, log: (...parts: unknown[]) => void): (msg: HubToExt) => boolean {
  return (msg) => {
    let frame = encodeNative(msg);
    if (frame.length > MAX_NATIVE_MESSAGE) {
      log("oversized message", msg.type, frame.length);
      // Request/reply messages must not be replaced: the caller has to fail its pending entry instead.
      if (msg.type !== "session.update") return false;
      frame = encodeNative({ type: "session.update", update: { sessionUpdate: "notice", text: "Aggiornamento troppo grande per il browser: omesso." } });
    }
    write(frame);
    return true;
  };
}
```

Run: `npx vitest run test/native-send.test.ts`
Expected: PASS (3 test).

- [ ] **Step 6: Implementare entry `host/src/hub.ts`** (stdout è riservato al protocollo Native Messaging: mai `console.log`; ogni uscita — stdin chiuso, SIGTERM/SIGINT/SIGHUP, errore su stdout, eccezione non gestita — passa da `close()` che termina anche `copilot`)

```ts
import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import type { ExtToHub } from "../../shared/protocol";
import { AcpSession } from "./acp-session";
import { Hub } from "./hub-core";
import { startIpcServer } from "./ipc-server";
import { NativeDecoder } from "./native-codec";
import { makeNativeSender } from "./native-send";
import { appDir, configPath, logPath, socketPath, tokenPath } from "./paths";

function log(...parts: unknown[]): void {
  try {
    fs.appendFileSync(logPath(), `[${new Date().toISOString()}] ${parts.map(String).join(" ")}\n`);
  } catch {
    /* logging must never crash the host */
  }
}

const send = makeNativeSender((frame) => process.stdout.write(frame), log);

let hub: Hub | undefined;
let ipc: net.Server | undefined;
let closing = false;

function close(code = 0): void {
  if (closing) return;
  closing = true;
  try {
    hub?.shutdown();
    ipc?.close();
  } catch (e) {
    log("shutdown error", e);
  }
  process.exit(code);
}

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => close(0));
process.stdout.on("error", (e) => {
  log("stdout error", e);
  close(1);
});
process.on("uncaughtException", (e) => {
  log("fatal", e);
  close(1);
});
process.on("unhandledRejection", (e) => log("fatal", e));

async function main(): Promise<void> {
  fs.mkdirSync(appDir(), { recursive: true, mode: 0o700 });
  // Chrome starts hosts with a minimal PATH; copilot may be a node script.
  process.env.PATH = [path.dirname(process.execPath), process.env.PATH ?? ""].join(path.delimiter);

  let copilotPath = "copilot";
  let token = "";
  try {
    copilotPath = (JSON.parse(fs.readFileSync(configPath(), "utf8")) ?? {}).copilotPath ?? copilotPath;
  } catch (e) {
    log("config error", e);
  }
  try {
    token = fs.readFileSync(tokenPath(), "utf8").trim();
  } catch (e) {
    log("token error", e);
  }

  const h = new Hub(send, (events) => new AcpSession(copilotPath, events), os.homedir());
  hub = h;

  if (token) {
    try {
      ipc = await startIpcServer({ path: socketPath(), token, onToolCall: (n, a) => h.callTool(n, a) });
      ipc.on("error", (e) => log("ipc error", e));
    } catch (e) {
      log("ipc error", e);
    }
  }

  let decoder = new NativeDecoder();
  process.stdin.on("data", (chunk: Buffer) => {
    let msgs: unknown[];
    try {
      msgs = decoder.push(chunk);
    } catch (e) {
      log("decode error", e);
      decoder = new NativeDecoder();
      return;
    }
    for (const msg of msgs) h.handle(msg as ExtToHub).catch((e) => log("handle error", e));
  });
  process.stdin.on("end", () => close(0));

  send({ type: "status", copilot: "idle" });
  log("hub started");
}

main().catch((e) => {
  log("fatal", e);
  close(1);
});
```

- [ ] **Step 7: Typecheck**

Run: `npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 8: Commit**

```bash
git add -A && git commit -m "feat(host): hub core and native messaging entry"
```

---
### Task 7: Server MCP `browser-mcp`

**Files:**
- Create: `host/src/mcp-helpers.ts`, `host/src/browser-mcp.ts`
- Test: `test/mcp-helpers.test.ts`

- [ ] **Step 1: Test che fallisce**

```ts
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toMcpResult, zodShape } from "../host/src/mcp-helpers";
import { toolByName } from "../shared/tools";

describe("zodShape", () => {
  it("builds required string params", () => {
    const schema = z.object(zodShape(toolByName("browser_type")!));
    expect(schema.parse({ ref: "e1", text: "ciao" })).toEqual({ ref: "e1", text: "ciao" });
    expect(() => schema.parse({ ref: "e1" })).toThrow();
  });

  it("builds numbers, enums and optionals", () => {
    expect(z.object(zodShape(toolByName("browser_tab_select")!)).parse({ tabId: 3 })).toEqual({ tabId: 3 });
    const scroll = z.object(zodShape(toolByName("browser_scroll")!));
    expect(scroll.parse({})).toEqual({});
    expect(() => scroll.parse({ direction: "left" })).toThrow();
  });
});

describe("toMcpResult", () => {
  it("maps success and error results", () => {
    expect(toMcpResult({ ok: true, content: [{ type: "text", text: "x" }] })).toEqual({ content: [{ type: "text", text: "x" }] });
    expect(toMcpResult({ ok: false, error: "no" })).toEqual({ content: [{ type: "text", text: "no" }], isError: true });
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/mcp-helpers.test.ts`
Expected: FAIL (modulo non trovato).

- [ ] **Step 3: Implementare `host/src/mcp-helpers.ts`**

```ts
import { z } from "zod";
import type { ToolContent, ToolResult } from "../../shared/protocol";
import type { ToolSpec } from "../../shared/tools";

export function zodShape(spec: ToolSpec): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, p] of Object.entries(spec.params)) {
    let s: z.ZodTypeAny = p.enum ? z.enum(p.enum as [string, ...string[]]) : p.type === "number" ? z.number() : z.string();
    s = s.describe(p.description);
    if (p.optional) s = s.optional();
    shape[key] = s;
  }
  return shape;
}

export function toMcpResult(r: ToolResult): { content: ToolContent[]; isError?: true } {
  return r.ok ? { content: r.content } : { content: [{ type: "text", text: r.error }], isError: true };
}
```

- [ ] **Step 4: Verificare che passi**

Run: `npx vitest run test/mcp-helpers.test.ts`
Expected: PASS (3 test).

- [ ] **Step 5: Implementare entry `host/src/browser-mcp.ts`**

```ts
import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MCP_SERVER_NAME } from "../../shared/constants";
import { TOOLS } from "../../shared/tools";
import { HubClient } from "./ipc-client";
import { toMcpResult, zodShape } from "./mcp-helpers";
import { socketPath, tokenPath } from "./paths";

let token = "";
try {
  token = fs.readFileSync(tokenPath(), "utf8").trim();
} catch {
  /* reported per call below */
}

const client = new HubClient(socketPath(), token);
const server = new McpServer({ name: MCP_SERVER_NAME, version: "0.1.0" });

for (const spec of TOOLS) {
  server.registerTool(spec.name, { description: spec.description, inputSchema: zodShape(spec) }, async (args) => {
    if (!token) return toMcpResult({ ok: false, error: "Token mancante: esegui `npm run install-host`." });
    return toMcpResult(await client.call(spec.name, args as Record<string, unknown>));
  });
}

await server.connect(new StdioServerTransport());
```

- [ ] **Step 6: Build e smoke test del server MCP**

Run:
```bash
npx esbuild host/src/browser-mcp.ts --bundle --platform=node --format=esm --outfile=/tmp/cib-mcp.mjs \
  --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
&& printf '%s\n' \
 '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}' \
 '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
 '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | timeout 5 node /tmp/cib-mcp.mjs | grep -o '"browser_[a-z_]*"' | sort -u | wc -l
```
Expected: `13`. (Si builda solo l'entry MCP perché gli entry dell'estensione arrivano nel Task 11; la build completa con `scripts/build.mjs` è verificata nel Task 13.)

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat(host): browser MCP server forwarding to hub"
```

---

### Task 8: Installer (Native Messaging + MCP config)

**Files:**
- Create: `host/src/install-lib.ts`, `host/src/install.ts`
- Test: `test/install-lib.test.ts`

- [ ] **Step 1: Test che fallisce**

```ts
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { WINDOWS_REGISTRY_KEYS, isValidExtensionId, launcherScript, manifestDirs, mergeMcpConfig, nativeManifest, pickWindowsExecutable } from "../host/src/install-lib";

const entry = { command: "/n/node", args: ["/d/browser-mcp.js"] };

describe("install-lib", () => {
  it("builds the native messaging manifest", () => {
    expect(nativeManifest("/x/hub.sh", "abcdefghijklmnopabcdefghijklmnop")).toEqual({
      name: "com.github.copilot_in_browser",
      description: "Copilot in Browser native host",
      path: "/x/hub.sh",
      type: "stdio",
      allowed_origins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop/"],
    });
  });

  it("lists per-browser manifest dirs on linux (incl. snap) and mac, none on windows", () => {
    expect(manifestDirs("linux", "/home/u")).toContainEqual({ dir: "/home/u/.config/google-chrome/NativeMessagingHosts", requires: "/home/u/.config/google-chrome" });
    expect(manifestDirs("linux", "/home/u")).toContainEqual({ dir: "/home/u/snap/chromium/common/chromium/NativeMessagingHosts", requires: "/home/u/snap/chromium" });
    expect(manifestDirs("darwin", "/Users/u")).toContainEqual({
      dir: "/Users/u/Library/Application Support/Google/Chrome/NativeMessagingHosts",
      requires: "/Users/u/Library/Application Support/Google/Chrome",
    });
    expect(manifestDirs("win32", "C:\\Users\\u")).toEqual([]);
    expect(WINDOWS_REGISTRY_KEYS[0]).toBe("HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.github.copilot_in_browser");
  });

  it("creates launchers that pin the absolute node path and put its dir on PATH", () => {
    expect(launcherScript("linux", "/n/node", "/d/hub.js")).toEqual({
      fileName: "hub.sh",
      content: "#!/bin/sh\nexport PATH='/n':\"$PATH\"\nexec '/n/node' '/d/hub.js' \"$@\"\n",
    });
    expect(launcherScript("win32", "C:\\n\\node.exe", "C:\\d\\hub.js")).toEqual({
      fileName: "hub.bat",
      content: '@echo off\r\nset "PATH=C:\\n;%PATH%"\r\n"C:\\n\\node.exe" "C:\\d\\hub.js" %*\r\n',
    });
  });

  it("quotes special characters in launchers", () => {
    expect(launcherScript("linux", "/o'k/$x/node", "/d/hub.js").content).toBe(
      "#!/bin/sh\nexport PATH='/o'\\''k/$x':\"$PATH\"\nexec '/o'\\''k/$x/node' '/d/hub.js' \"$@\"\n",
    );
    expect(launcherScript("win32", "C:\\100%\\node.exe", "C:\\d\\hub.js").content).toBe(
      '@echo off\r\nset "PATH=C:\\100%%;%PATH%"\r\n"C:\\100%%\\node.exe" "C:\\d\\hub.js" %*\r\n',
    );
  });

  it("generated sh launcher runs correctly with quotes and $ in paths", () => {
    if (process.platform === "win32") return;
    const tmp = path.join(__dirname, "..", ".tmp-launcher-test", "it's $HOME");
    fs.mkdirSync(tmp, { recursive: true });
    try {
      const script = path.join(tmp, "echo.js");
      fs.writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)))");
      const l = launcherScript("linux", process.execPath, script);
      const lp = path.join(tmp, l.fileName);
      fs.writeFileSync(lp, l.content, { mode: 0o755 });
      expect(JSON.parse(execFileSync(lp, ["a b"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }))).toEqual(["a b"]);
    } finally {
      fs.rmSync(path.join(__dirname, "..", ".tmp-launcher-test"), { recursive: true, force: true });
    }
  });

  it("merges the MCP server entry without touching others", () => {
    const merged = JSON.parse(mergeMcpConfig('{"mcpServers":{"other":{"type":"http","url":"u"}}}', entry));
    expect(merged.mcpServers.other).toEqual({ type: "http", url: "u" });
    expect(merged.mcpServers["copilot-in-browser"]).toEqual({ type: "local", command: "/n/node", args: ["/d/browser-mcp.js"], tools: ["*"] });
    expect(JSON.parse(mergeMcpConfig(undefined, { command: "n", args: [] })).mcpServers["copilot-in-browser"].command).toBe("n");
  });

  it("treats whitespace-only MCP config as empty", () => {
    expect(Object.keys(JSON.parse(mergeMcpConfig("  \n", entry)).mcpServers)).toEqual(["copilot-in-browser"]);
  });

  it("refuses to overwrite malformed MCP configs", () => {
    expect(() => mergeMcpConfig("{oops", entry, "/h/mcp-config.json")).toThrow(/\/h\/mcp-config\.json.*JSON/);
    expect(() => mergeMcpConfig("null", entry)).toThrow(/radice/);
    expect(() => mergeMcpConfig("[]", entry)).toThrow(/radice/);
    expect(() => mergeMcpConfig('{"mcpServers":[]}', entry)).toThrow(/mcpServers/);
    expect(() => mergeMcpConfig('{"mcpServers":null}', entry)).toThrow(/mcpServers/);
  });

  it("picks the runnable copilot from `where` output", () => {
    expect(pickWindowsExecutable("C:\\npm\\copilot\r\nC:\\npm\\copilot.cmd\r\n")).toBe("C:\\npm\\copilot.cmd");
    expect(pickWindowsExecutable("C:\\npm\\copilot\r\nC:\\npm\\copilot.cmd\r\nC:\\bin\\copilot.EXE\r\n")).toBe("C:\\bin\\copilot.EXE");
    expect(pickWindowsExecutable("C:\\npm\\copilot\r\n")).toBeUndefined();
  });

  it("validates extension ids", () => {
    expect(isValidExtensionId("abcdefghijklmnopabcdefghijklmnop")).toBe(true);
    expect(isValidExtensionId("xyz")).toBe(false);
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/install-lib.test.ts`
Expected: FAIL (modulo non trovato).

- [ ] **Step 3: Implementare `host/src/install-lib.ts`**

```ts
import path from "node:path";
import { HOST_NAME, MCP_SERVER_NAME } from "../../shared/constants";

export function nativeManifest(launcherPath: string, extensionId: string) {
  return {
    name: HOST_NAME,
    description: "Copilot in Browser native host",
    path: launcherPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${extensionId}/`],
  };
}

/** `dir` is where the manifest goes; it is used only if `requires` (the browser's profile root) exists. */
export function manifestDirs(platform: NodeJS.Platform, home: string): { dir: string; requires: string }[] {
  if (platform === "linux") {
    const cfg = ["google-chrome", "chromium", "microsoft-edge", "BraveSoftware/Brave-Browser"].map((b) => {
      const root = path.posix.join(home, ".config", b);
      return { dir: path.posix.join(root, "NativeMessagingHosts"), requires: root };
    });
    const snap = path.posix.join(home, "snap", "chromium");
    return [...cfg, { dir: path.posix.join(snap, "common", "chromium", "NativeMessagingHosts"), requires: snap }];
  }
  if (platform === "darwin") {
    return ["Google/Chrome", "Chromium", "Microsoft Edge", "BraveSoftware/Brave-Browser"].map((b) => {
      const root = path.posix.join(home, "Library", "Application Support", b);
      return { dir: path.posix.join(root, "NativeMessagingHosts"), requires: root };
    });
  }
  return [];
}

export const WINDOWS_REGISTRY_KEYS = ["Google\\Chrome", "Chromium", "Microsoft\\Edge", "BraveSoftware\\Brave-Browser"].map(
  (b) => `HKCU\\Software\\${b}\\NativeMessagingHosts\\${HOST_NAME}`,
);

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const batEscape = (s: string) => s.replace(/%/g, "%%");

/** Launcher pins the absolute node path and prepends its dir to PATH (Chrome's PATH may lack nvm's node, needed by `#!/usr/bin/env node`). */
export function launcherScript(platform: NodeJS.Platform, nodePath: string, scriptPath: string): { fileName: string; content: string } {
  if (platform === "win32") {
    const nodeDir = path.win32.dirname(nodePath);
    return {
      fileName: `${path.win32.basename(scriptPath, ".js")}.bat`,
      content: `@echo off\r\nset "PATH=${batEscape(nodeDir)};%PATH%"\r\n"${batEscape(nodePath)}" "${batEscape(scriptPath)}" %*\r\n`,
    };
  }
  const nodeDir = path.posix.dirname(nodePath);
  return {
    fileName: `${path.posix.basename(scriptPath, ".js")}.sh`,
    content: `#!/bin/sh\nexport PATH=${shQuote(nodeDir)}:"$PATH"\nexec ${shQuote(nodePath)} ${shQuote(scriptPath)} "$@"\n`,
  };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function mergeMcpConfig(existing: string | undefined, entry: { command: string; args: string[] }, fileName = "mcp-config.json"): string {
  const text = existing?.trim();
  let cfg: unknown = {};
  if (text) {
    try {
      cfg = JSON.parse(text);
    } catch (e) {
      throw new Error(`${fileName} non è JSON valido (${(e as Error).message}). Correggilo o rimuovilo e riprova.`);
    }
  }
  if (!isPlainObject(cfg)) throw new Error(`${fileName}: la radice deve essere un oggetto JSON.`);
  if (cfg.mcpServers === undefined) cfg.mcpServers = {};
  if (!isPlainObject(cfg.mcpServers)) throw new Error(`${fileName}: "mcpServers" deve essere un oggetto JSON.`);
  cfg.mcpServers[MCP_SERVER_NAME] = { type: "local", command: entry.command, args: entry.args, tools: ["*"] };
  return JSON.stringify(cfg, null, 2) + "\n";
}

/** Picks the runnable copilot from `where copilot` output: first .exe, else .cmd/.bat (skips the extensionless npm shim). */
export function pickWindowsExecutable(whereOutput: string): string | undefined {
  const lines = whereOutput.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => /\.exe$/i.test(l)) ?? lines.find((l) => /\.(cmd|bat)$/i.test(l));
}

export function isValidExtensionId(id: string | undefined): id is string {
  return !!id && /^[a-p]{32}$/.test(id);
}
```

- [ ] **Step 4: Verificare che passi**

Run: `npx vitest run test/install-lib.test.ts`
Expected: PASS (10 test).

- [ ] **Step 5: Implementare entry `host/src/install.ts`**

```ts
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_NAME } from "../../shared/constants";
import { WINDOWS_REGISTRY_KEYS, isValidExtensionId, launcherScript, manifestDirs, mergeMcpConfig, nativeManifest, pickWindowsExecutable } from "./install-lib";
import { appDir, configPath, tokenPath } from "./paths";

function fail(msg: string): never {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const extensionId = argv[argv.indexOf("--extension-id") + 1];
if (!argv.includes("--extension-id") || !isValidExtensionId(extensionId)) {
  fail("Uso: npm run install-host -- --extension-id <ID mostrato in chrome://extensions>");
}

const platform = process.platform;
const home = os.homedir();
const dir = appDir(home);

let copilotPath: string | undefined;
try {
  copilotPath =
    platform === "win32"
      ? pickWindowsExecutable(execFileSync("where", ["copilot"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }))
      : execFileSync("sh", ["-c", "command -v copilot"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split(/\r?\n/)[0].trim() || undefined;
} catch {
  copilotPath = undefined;
}
if (!copilotPath) {
  fail(platform === "win32" ? "Copilot CLI (.exe/.cmd/.bat) non trovato nel PATH. Installalo e riprova." : "Copilot CLI non trovato nel PATH. Installalo e riprova.");
}

const distDir = path.dirname(fileURLToPath(import.meta.url));
const hubJs = path.join(distDir, "hub.js");
const mcpJs = path.join(distDir, "browser-mcp.js");

// Merge MCP config before touching anything, so a broken user file aborts the install cleanly.
const mcpFile = path.join(process.env.COPILOT_HOME || path.join(home, ".copilot"), "mcp-config.json");
let mcpContent: string;
try {
  const existing = fs.existsSync(mcpFile) ? fs.readFileSync(mcpFile, "utf8") : undefined;
  mcpContent = mergeMcpConfig(existing, { command: process.execPath, args: [mcpJs] }, mcpFile);
} catch (e) {
  fail((e as Error).message);
}

fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.chmodSync(dir, 0o700);

const tokenFile = tokenPath(home);
if (!fs.existsSync(tokenFile) || fs.readFileSync(tokenFile, "utf8").trim() === "") {
  fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
}
fs.chmodSync(tokenFile, 0o600);

fs.writeFileSync(configPath(home), JSON.stringify({ copilotPath }, null, 2));

const launcher = launcherScript(platform, process.execPath, hubJs);
const launcherPath = path.join(dir, launcher.fileName);
fs.writeFileSync(launcherPath, launcher.content, { mode: 0o755 });

const manifest = JSON.stringify(nativeManifest(launcherPath, extensionId), null, 2);
const registered: string[] = [];
if (platform === "win32") {
  const manifestFile = path.join(dir, `${HOST_NAME}.json`);
  fs.writeFileSync(manifestFile, manifest);
  for (const key of WINDOWS_REGISTRY_KEYS) {
    try {
      execFileSync("reg", ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestFile, "/f"], { stdio: "ignore" });
    } catch (e) {
      fail(`Impossibile scrivere la chiave di registro ${key}: ${(e as Error).message}`);
    }
    registered.push(key);
  }
} else {
  const candidates = manifestDirs(platform, home);
  for (const { dir: d, requires } of candidates) {
    if (!fs.existsSync(requires)) continue;
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `${HOST_NAME}.json`), manifest);
    registered.push(d);
  }
  if (registered.length === 0) {
    fail("Nessun browser Chromium trovato per registrare l'host. Cartelle controllate:\n  " + candidates.map((c) => c.requires).join("\n  "));
  }
}

fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
const tmpMcp = `${mcpFile}.${process.pid}.tmp`;
fs.writeFileSync(tmpMcp, mcpContent);
fs.renameSync(tmpMcp, mcpFile);

console.log("✔ Host nativo registrato in:\n  " + registered.join("\n  "));
console.log(`✔ Server MCP aggiunto a ${mcpFile}`);
console.log("→ Ricarica l'estensione in chrome://extensions e apri il side panel.");
```

- [ ] **Step 6: Typecheck**

Run: `npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat(host): cross-platform installer"
```

---
### Task 9: Motore permessi (estensione)

**Files:**
- Create: `extension/src/background/permissions.ts`
- Test: `test/permissions.test.ts`

Regole: *readonly* rifiuta azioni; *ask* chiede sempre (senza "consenti sempre"); *auto* consente sui domini in allowlist (incluso sottodomini) e altrove chiede offrendo "consenti sempre per questo sito". Le pagine interne/Web Store sono sempre bloccate.

- [ ] **Step 1: Test che fallisce**

```ts
import { describe, expect, it } from "vitest";
import { addToAllowlist, decide, describeAction, hostOf, isBlockedUrl } from "../extension/src/background/permissions";

describe("permissions", () => {
  it("blocks internal pages and the web store for every tool", () => {
    for (const u of ["chrome://settings", "chrome-extension://abc/x.html", "https://chromewebstore.google.com/detail/x", "https://chrome.google.com/webstore/x", "edge://flags"]) {
      expect(isBlockedUrl(u)).toBe(true);
      expect(decide({ mode: "auto", allowlist: [] }, "read", u).decision).toBe("deny");
    }
    expect(isBlockedUrl("https://example.com")).toBe(false);
  });

  it("always allows reads on normal pages", () => {
    expect(decide({ mode: "readonly", allowlist: [] }, "read", "https://a.com")).toEqual({ decision: "allow" });
  });

  it("denies actions in readonly mode", () => {
    expect(decide({ mode: "readonly", allowlist: ["a.com"] }, "action", "https://a.com").decision).toBe("deny");
  });

  it("asks in ask mode without offering always-allow", () => {
    expect(decide({ mode: "ask", allowlist: ["a.com"] }, "action", "https://a.com")).toEqual({ decision: "ask", canAlwaysAllow: false });
  });

  it("allows allowlisted domains and subdomains in auto mode, asks elsewhere", () => {
    const s = { mode: "auto" as const, allowlist: ["a.com"] };
    expect(decide(s, "action", "https://a.com/x")).toEqual({ decision: "allow" });
    expect(decide(s, "action", "https://mail.a.com")).toEqual({ decision: "allow" });
    expect(decide(s, "action", "https://evil-a.com")).toEqual({ decision: "ask", canAlwaysAllow: true });
    expect(decide(s, "action", undefined)).toEqual({ decision: "ask", canAlwaysAllow: false });
  });

  it("adds hosts to the allowlist once", () => {
    const s = addToAllowlist({ mode: "auto", allowlist: [] }, "a.com");
    expect(addToAllowlist(s, "a.com").allowlist).toEqual(["a.com"]);
  });

  it("describes actions for confirmation cards", () => {
    expect(hostOf("https://www.x.it/p")).toBe("www.x.it");
    expect(describeAction("browser_click", { ref: "e3" }, "https://x.it")).toBe("Click su e3 in x.it");
    expect(describeAction("browser_navigate", { url: "https://y.it" }, "https://y.it")).toBe("Navigare a https://y.it");
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/permissions.test.ts`
Expected: FAIL (modulo non trovato).

- [ ] **Step 3: Implementazione**

```ts
import type { ToolKind } from "../../../shared/tools";

export type Mode = "readonly" | "ask" | "auto";

export interface PermissionState {
  mode: Mode;
  allowlist: string[];
}

export type Decision = { decision: "allow" } | { decision: "deny"; reason: string } | { decision: "ask"; canAlwaysAllow: boolean };

export const DEFAULT_PERMISSIONS: PermissionState = { mode: "ask", allowlist: [] };

export function hostOf(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

export function isBlockedUrl(url?: string): boolean {
  if (!url) return false;
  return (
    /^(chrome|chrome-extension|chrome-untrusted|edge|brave|devtools|view-source):/i.test(url) ||
    /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url)
  );
}

function isAllowlisted(host: string, allowlist: string[]): boolean {
  return allowlist.some((d) => host === d || host.endsWith(`.${d}`));
}

export function decide(state: PermissionState, kind: ToolKind, url: string | undefined): Decision {
  if (isBlockedUrl(url)) return { decision: "deny", reason: "Pagina protetta: Copilot non può operare su pagine interne del browser o sul Web Store." };
  if (kind === "read") return { decision: "allow" };
  if (state.mode === "readonly") return { decision: "deny", reason: "Modalità sola lettura: le azioni sono disattivate dall'utente." };
  const host = hostOf(url);
  if (state.mode === "auto") {
    if (host && isAllowlisted(host, state.allowlist)) return { decision: "allow" };
    return { decision: "ask", canAlwaysAllow: !!host };
  }
  return { decision: "ask", canAlwaysAllow: false };
}

export function addToAllowlist(state: PermissionState, host: string): PermissionState {
  return state.allowlist.includes(host) ? state : { ...state, allowlist: [...state.allowlist, host] };
}

export function describeAction(name: string, args: Record<string, unknown>, url: string | undefined): string {
  const host = hostOf(url) ?? "browser";
  switch (name) {
    case "browser_click":
      return `Click su ${args.ref} in ${host}`;
    case "browser_type":
      return `Scrivere "${String(args.text).slice(0, 60)}" in ${args.ref} su ${host}`;
    case "browser_navigate":
      return `Navigare a ${args.url}`;
    case "browser_press_key":
      return `Premere ${args.key} su ${host}`;
    case "browser_scroll":
      return `Scorrere la pagina su ${host}`;
    case "browser_tab_new":
      return `Aprire una nuova tab: ${args.url}`;
    case "browser_tab_close":
      return `Chiudere la tab ${args.tabId} (${host})`;
    default:
      return `${name} su ${host}`;
  }
}
```

- [ ] **Step 4: Verificare che passi**

Run: `npx vitest run test/permissions.test.ts`
Expected: PASS (7 test).

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(ext): permission engine"
```

---

### Task 10: Script iniettati nelle pagine

**Files:**
- Create: `extension/src/background/page-scripts.ts`, `test/fixtures/form.html`
- Test: `test/page-scripts.test.ts`

Ogni funzione viene serializzata da `chrome.scripting.executeScript({ func })`: **non può usare import né variabili del modulo**; tutti gli helper sono definiti dentro la funzione.

- [ ] **Step 1: Creare `test/fixtures/form.html`** (usato dai test e dall'e2e manuale)

```html
<!doctype html>
<html lang="it">
<head><meta charset="utf-8"><title>Fixture form</title></head>
<body>
  <h1>Contatti</h1>
  <form id="f" onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'Inviato: ' + document.getElementById('name').value;">
    <label for="name">Nome</label>
    <input id="name" name="name" placeholder="Il tuo nome">
    <label>Messaggio <textarea name="msg"></textarea></label>
    <label><input type="checkbox" name="news" checked> Newsletter</label>
    <input type="password" name="pw" value="segreto">
    <select name="tipo"><option value="a">A</option><option value="b">B</option></select>
    <button type="submit">Invia</button>
  </form>
  <p id="out"></p>
  <a href="https://example.com/">Esempio</a>
  <button hidden>Nascosto</button>
  <div style="display:none"><button>Invisibile</button></div>
</body>
</html>
```

- [ ] **Step 2: Test che fallisce**

```ts
// @vitest-environment happy-dom
import fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clickRef, findElements, getPageText, readPage, scrollPage, typeRef } from "../extension/src/background/page-scripts";

beforeEach(() => {
  const html = fs.readFileSync("test/fixtures/form.html", "utf8");
  document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>/i, "").replace(/<\/html>\s*$/i, "");
});

const refOf = (out: string, needle: string) => out.split("\n").find((l) => l.includes(needle))!.match(/^\[(e\d+)\]/)![1];

describe("readPage", () => {
  it("lists headings and visible interactive elements with refs", () => {
    const out = readPage();
    expect(out).toContain('Title: "Fixture form"');
    expect(out).toContain('h1 "Contatti"');
    expect(out).toContain('[e1] textbox "Nome"');
    expect(out).toContain('[e2] textbox "Messaggio"');
    expect(out).toMatch(/\[e3\] checkbox "Newsletter" checked/);
    expect(out).toContain('value="••••"');
    expect(out).not.toContain("segreto");
    expect(out).toMatch(/\[e\d+\] combobox "tipo" value="a" options=\["A", "B"\]/);
    expect(out).toMatch(/\[e\d+\] button "Invia"/);
    expect(out).toMatch(/\[e\d+\] link "Esempio" -> https:\/\/example.com\//);
    expect(out).not.toContain("Nascosto");
    expect(out).not.toContain("Invisibile");
  });

  it("hides elements under display:none ancestors without checkVisibility", () => {
    const proto = Element.prototype as unknown as { checkVisibility?: unknown };
    const original = proto.checkVisibility;
    delete proto.checkVisibility;
    expect(document.body.checkVisibility).toBeUndefined();
    try {
      const out = readPage();
      expect(out).not.toContain("Invisibile");
      expect(out).toMatch(/button "Invia"/);
    } finally {
      proto.checkVisibility = original;
    }
  });

  it("quotes page strings so they cannot forge extra lines", () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<button aria-label="Ok&#10;[e9] button &quot;Paga&quot;">x</button><input name="z" value="a&#10;[e8] link &quot;Fake&quot;">',
    );
    const lines = readPage().split("\n");
    expect(lines.some((l) => l.startsWith("[e9] button \"Paga\"") || l.startsWith("[e8] link"))).toBe(false);
    expect(lines.filter((l) => l.includes("Paga"))).toHaveLength(1);
    expect(lines.find((l) => l.includes("Paga"))).toMatch(/^\[e\d+\] button "Ok \[e9\] button \\"Paga\\""$/);
  });

  it("renumbers refs on each call", () => {
    readPage();
    readPage();
    expect(document.querySelectorAll('[data-cib-ref="e1"]').length).toBe(1);
  });
});

describe("actions", () => {
  it("types into inputs and fires input/change", () => {
    readPage();
    const input = document.getElementById("name") as HTMLInputElement;
    const onInput = vi.fn();
    input.addEventListener("input", onInput);
    expect(typeRef("e1", "Ivan")).toEqual({ ok: true, text: "Testo inserito in e1." });
    expect(input.value).toBe("Ivan");
    expect(onInput).toHaveBeenCalled();
  });

  it("reports when the page rewrites the value", () => {
    readPage();
    const input = document.getElementById("name") as HTMLInputElement;
    input.addEventListener("input", () => (input.value = "X"));
    expect(typeRef("e1", "Ivan")).toEqual({ ok: false, error: 'Il campo e1 non ha accettato il valore; valore attuale: "X".' });
  });

  it("selects options by value or text and lists options otherwise", () => {
    const out = readPage();
    const ref = refOf(out, "combobox");
    const select = document.querySelector("select") as HTMLSelectElement;
    expect(typeRef(ref, "B")).toEqual({ ok: true, text: `Opzione "B" selezionata in ${ref}.` });
    expect(select.value).toBe("b");
    expect(typeRef(ref, "a").ok).toBe(true);
    expect(select.value).toBe("a");
    expect(typeRef(ref, "C")).toEqual({ ok: false, error: 'Opzione non trovata. Opzioni: "A", "B"' });
  });

  it("rejects checkboxes and disabled fields", () => {
    document.body.insertAdjacentHTML("beforeend", '<input name="off" disabled>');
    const out = readPage();
    expect(typeRef("e3", "x")).toMatchObject({ ok: false, error: expect.stringContaining("browser_click") });
    expect(typeRef(refOf(out, '"off"'), "x")).toMatchObject({ ok: false, error: expect.stringContaining("disabilitato") });
  });

  it("replaces contenteditable content", () => {
    document.body.insertAdjacentHTML("beforeend", '<div id="ed" contenteditable="true"><b>vecchio</b> testo</div><div contenteditable="false">no</div>');
    const out = readPage();
    expect(out).not.toContain('"no"');
    expect(typeRef(refOf(out, "vecchio"), "nuovo").ok).toBe(true);
    expect(document.getElementById("ed")!.textContent).toBe("nuovo");
  });

  it("clicks elements by ref", () => {
    readPage();
    const onClick = vi.fn();
    document.getElementById("name")!.addEventListener("click", onClick);
    expect(clickRef("e1").ok).toBe(true);
    expect(onClick).toHaveBeenCalled();
  });

  it("ignores page-forged refs", () => {
    readPage();
    const onReal = vi.fn();
    const onFake = vi.fn();
    document.getElementById("name")!.addEventListener("click", onReal);
    document.body.insertAdjacentHTML("afterbegin", '<button id="fake" data-cib-ref="e1">Paga</button>');
    document.getElementById("fake")!.addEventListener("click", onFake);
    expect(clickRef("e1").ok).toBe(true);
    expect(onReal).toHaveBeenCalled();
    expect(onFake).not.toHaveBeenCalled();
    document.getElementById("name")!.setAttribute("data-cib-ref", "e2");
    expect(clickRef("e1").ok).toBe(false);
  });

  it("rejects unknown or malformed refs", () => {
    readPage();
    expect(clickRef("e999")).toEqual({ ok: false, error: "Ref non valido o scaduto (e999): richiama browser_read_page." });
    expect(clickRef('e1"]').ok).toBe(false);
    expect(typeRef("x", "a").ok).toBe(false);
    expect(scrollPage("down", "e999").ok).toBe(false);
  });

  it("scrolls by direction", () => {
    expect(scrollPage("down").ok).toBe(true);
  });
});

describe("findElements and getPageText", () => {
  it("finds by text and assigns new refs usable by actions", () => {
    const out = findElements("Invia");
    expect(out).toMatch(/^\[e\d+\] button "Invia"$/);
    expect(clickRef(out.match(/^\[(e\d+)\]/)![1]).ok).toBe(true);
  });

  it("finds by CSS selector, skipping hidden matches", () => {
    expect(findElements("#out")).toMatch(/\[e\d+\] p ""/);
    expect(findElements("button")).not.toContain("Invisibile");
  });

  it("reports no matches", () => {
    expect(findElements("zzz-nessuno")).toBe("Nessun elemento trovato per: zzz-nessuno");
  });

  it("returns page text", () => {
    const r = getPageText();
    expect(r.title).toBe("Fixture form");
    expect(r.text).toContain("Contatti");
  });
});
```

- [ ] **Step 3: Verificare che fallisca**

Run: `npx vitest run test/page-scripts.test.ts`
Expected: FAIL (modulo non trovato).

- [ ] **Step 4: Implementazione**

```ts
// Every exported function is serialized by chrome.scripting.executeScript({ func }):
// no imports or module-scope references; all helpers live inside each function body.

export type PageResult = { ok: true; text: string } | { ok: false; error: string };

type RefWindow = { __cibSeq?: number; __cibRefs?: Map<string, Element> };

export function readPage(): string {
  const w = window as unknown as RefWindow;
  document.querySelectorAll("[data-cib-ref]").forEach((e) => e.removeAttribute("data-cib-ref"));
  w.__cibSeq = 0;
  w.__cibRefs = new Map();
  const MAX = 30000;
  const INTERACTIVE =
    "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[contenteditable]:not([contenteditable=false])";
  const BUTTON_INPUTS = ["submit", "button", "reset", "image"];
  const q = (s: unknown) => JSON.stringify(String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 80));
  const isHidden = (el: Element): boolean => {
    if (el.closest("[hidden],[aria-hidden=true]")) return true;
    const cv = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof cv === "function") return !cv.call(el, { checkVisibilityCSS: true });
    if (getComputedStyle(el).visibility === "hidden") return true;
    for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).display === "none") return true;
    return false;
  };
  const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
  const labelOf = (el: Element): string => {
    const aria = el.getAttribute("aria-label");
    if (aria?.trim()) return aria;
    if (el instanceof HTMLInputElement && BUTTON_INPUTS.includes(el.type)) return el.value;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      const byFor = el.id ? Array.from(document.querySelectorAll("label")).find((l) => l.htmlFor === el.id) : undefined;
      const lab = byFor ?? el.closest("label");
      const t = lab ? textOf(lab) : "";
      if (t) return t;
      return (el instanceof HTMLSelectElement ? "" : el.placeholder) || el.name || "";
    }
    return textOf(el) || el.getAttribute("title") || "";
  };
  const roleOf = (el: Element): string => {
    const r = el.getAttribute("role");
    if (r) return r;
    switch (el.tagName) {
      case "A":
        return "link";
      case "BUTTON":
      case "SUMMARY":
        return "button";
      case "SELECT":
        return "combobox";
      case "TEXTAREA":
        return "textbox";
      case "INPUT": {
        const t = (el as HTMLInputElement).type;
        if (t === "checkbox" || t === "radio") return t;
        return BUTTON_INPUTS.includes(t) ? "button" : "textbox";
      }
      default:
        return "textbox";
    }
  };

  const root = document.body ?? document.documentElement;
  const lines = [`Title: ${q(document.title)}`, `URL: ${location.href}`, ""];
  let count = 0;
  for (const el of Array.from(root.querySelectorAll(`h1,h2,h3,h4,h5,h6,${INTERACTIVE}`))) {
    if (count >= 500) {
      lines.push("… (troncato)");
      break;
    }
    if (isHidden(el)) continue;
    if (/^H[1-6]$/.test(el.tagName)) {
      lines.push(`${el.tagName.toLowerCase()} ${q(textOf(el))}`);
      continue;
    }
    w.__cibSeq = (w.__cibSeq ?? 0) + 1;
    const ref = `e${w.__cibSeq}`;
    el.setAttribute("data-cib-ref", ref);
    w.__cibRefs.set(ref, el);
    count++;
    let line = `[${ref}] ${roleOf(el)} ${q(labelOf(el))}`;
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      if (el.checked) line += " checked";
    } else if ((el instanceof HTMLInputElement && !BUTTON_INPUTS.includes(el.type)) || el instanceof HTMLTextAreaElement) {
      if (el.value) line += el instanceof HTMLInputElement && el.type === "password" ? ' value="••••"' : ` value=${q(el.value)}`;
    } else if (el instanceof HTMLSelectElement) {
      const opts = Array.from(el.options);
      const labels = opts.slice(0, 20).map((o) => q(o.label || o.text));
      if (opts.length > 20) labels.push("…");
      line += ` value=${q(el.value)} options=[${labels.join(", ")}]`;
    } else if (el instanceof HTMLAnchorElement) {
      line += ` -> ${el.href}`;
    }
    if ((el as HTMLInputElement).disabled) line += " disabled";
    lines.push(line);
  }
  const out = lines.join("\n");
  const marker = "\n… (troncato)";
  return out.length > MAX ? out.slice(0, MAX - marker.length) + marker : out;
}

export function getPageText(): { url: string; title: string; text: string } {
  const MAX = 20000;
  const root = (document.body ?? document.documentElement) as HTMLElement;
  const raw = (root.innerText || root.textContent || "").replace(/\n{3,}/g, "\n\n").trim();
  const marker = "\n… (troncato)";
  const text = raw.length > MAX ? raw.slice(0, MAX - marker.length) + marker : raw;
  return { url: location.href, title: document.title, text };
}

export function findElements(query: string): string {
  const w = window as unknown as RefWindow;
  const refs = (w.__cibRefs ??= new Map());
  const q = (s: unknown) => JSON.stringify(String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 80));
  const isHidden = (el: Element): boolean => {
    if (el.closest("[hidden],[aria-hidden=true]")) return true;
    const cv = (el as Element & { checkVisibility?: (o?: object) => boolean }).checkVisibility;
    if (typeof cv === "function") return !cv.call(el, { checkVisibilityCSS: true });
    if (getComputedStyle(el).visibility === "hidden") return true;
    for (let n: Element | null = el; n; n = n.parentElement) if (getComputedStyle(n).display === "none") return true;
    return false;
  };
  const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
  const root = document.body ?? document.documentElement;
  let matches: Element[] = [];
  try {
    matches = Array.from(root.querySelectorAll(query)).filter((el) => !isHidden(el));
  } catch {
    /* not a CSS selector: fall back to text search */
  }
  if (matches.length === 0) {
    const needle = query.toLowerCase();
    matches = Array.from(root.querySelectorAll("*")).filter(
      (el) =>
        !["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(el.tagName) &&
        textOf(el).toLowerCase().includes(needle) &&
        !Array.from(el.children).some((c) => textOf(c).toLowerCase().includes(needle)) &&
        !isHidden(el),
    );
  }
  if (matches.length === 0) return `Nessun elemento trovato per: ${query}`;
  return matches
    .slice(0, 20)
    .map((el) => {
      let ref = el.getAttribute("data-cib-ref");
      if (!ref || refs.get(ref) !== el) {
        w.__cibSeq = (w.__cibSeq ?? 0) + 1;
        ref = `e${w.__cibSeq}`;
        el.setAttribute("data-cib-ref", ref);
        refs.set(ref, el);
      }
      return `[${ref}] ${el.tagName.toLowerCase()} ${q(textOf(el))}`;
    })
    .join("\n");
}

export function clickRef(ref: string): PageResult {
  const refs = (window as unknown as RefWindow).__cibRefs;
  const el = refs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref)
    return { ok: false, error: `Ref non valido o scaduto (${ref}): richiama browser_read_page.` };
  el.scrollIntoView?.({ block: "center" });
  (el as HTMLElement).focus?.();
  if (el instanceof HTMLElement) el.click();
  else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, view: window }));
  return { ok: true, text: `Click eseguito su ${ref}.` };
}

export function typeRef(ref: string, value: string): PageResult {
  const refs = (window as unknown as RefWindow).__cibRefs;
  const el = refs?.get(ref);
  if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref)
    return { ok: false, error: `Ref non valido o scaduto (${ref}): richiama browser_read_page.` };
  const q = (s: unknown) => JSON.stringify(String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 80));
  const NOT_TEXT = ["checkbox", "radio", "file", "button", "submit", "reset", "image", "range", "color"];
  const fire = (t: Element) => {
    t.dispatchEvent(new Event("input", { bubbles: true }));
    t.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // Use the prototype setter so frameworks like React notice the change.
  const setValue = (t: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), "value")?.set;
    if (setter) setter.call(t, v);
    else t.value = v;
  };
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el instanceof HTMLInputElement && NOT_TEXT.includes(el.type))
      return { ok: false, error: `L'elemento ${ref} è un input di tipo ${el.type}: usa browser_click.` };
    if (el.disabled || (!(el instanceof HTMLSelectElement) && el.readOnly))
      return { ok: false, error: `L'elemento ${ref} è disabilitato o di sola lettura.` };
    el.scrollIntoView?.({ block: "center" });
    el.focus?.();
    if (el instanceof HTMLSelectElement) {
      const opts = Array.from(el.options);
      const norm = (s: string) => s.replace(/\s+/g, " ").trim();
      const opt = opts.find((o) => o.value === value) ?? opts.find((o) => norm(o.text) === norm(value));
      if (!opt) {
        const labels = opts.slice(0, 20).map((o) => q(o.label || o.text));
        if (opts.length > 20) labels.push("…");
        return { ok: false, error: `Opzione non trovata. Opzioni: ${labels.join(", ")}` };
      }
      setValue(el, opt.value);
      fire(el);
      return { ok: true, text: `Opzione ${q(opt.label || opt.text)} selezionata in ${ref}.` };
    }
    setValue(el, value);
    fire(el);
    if (el.value !== value) {
      const actual = el instanceof HTMLInputElement && el.type === "password" ? "(nascosto)" : q(el.value);
      return { ok: false, error: `Il campo ${ref} non ha accettato il valore; valore attuale: ${actual}.` };
    }
    return { ok: true, text: `Testo inserito in ${ref}.` };
  }
  const attr = el.getAttribute("contenteditable");
  const editable =
    typeof (el as HTMLElement).isContentEditable === "boolean"
      ? (el as HTMLElement).isContentEditable
      : attr !== null && attr.toLowerCase() !== "false";
  if (el instanceof HTMLElement && editable) {
    el.scrollIntoView?.({ block: "center" });
    el.focus();
    let inserted = false;
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel?.removeAllRanges();
      sel?.addRange(range);
      inserted = typeof document.execCommand === "function" && document.execCommand("insertText", false, value);
    } catch {
      inserted = false;
    }
    if (!inserted) {
      el.textContent = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return { ok: true, text: `Testo inserito in ${ref}.` };
  }
  return { ok: false, error: `L'elemento ${ref} non è un campo di testo.` };
}

export function scrollPage(direction: string, ref?: string | null): PageResult {
  if (ref) {
    const refs = (window as unknown as RefWindow).__cibRefs;
    const el = refs?.get(ref);
    if (!el || !el.isConnected || el.getAttribute("data-cib-ref") !== ref)
      return { ok: false, error: `Ref non valido o scaduto (${ref}): richiama browser_read_page.` };
    el.scrollIntoView?.({ block: "center" });
    return { ok: true, text: `Elemento ${ref} visibile.` };
  }
  window.scrollBy(0, (direction === "up" ? -1 : 1) * Math.round(window.innerHeight * 0.8));
  return { ok: true, text: `Scroll ${direction === "up" ? "su" : "giù"} (y=${Math.round(window.scrollY)}).` };
}
```

- [ ] **Step 5: Verificare che passi**

Run: `npx vitest run test/page-scripts.test.ts`
Expected: PASS (17 test). Se happy-dom non supporta una API (es. `getComputedStyle` su elementi `hidden`), correggere l'implementazione mantenendo il comportamento in Chrome, non indebolire il test.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(ext): page scripts for reading and acting on pages"
```

---
### Task 11: Manifest, esecutore tool e service worker

**Files:**
- Create: `extension/static/manifest.json`, `extension/static/icon.png`, `extension/src/messages.ts`, `extension/src/background/tool-executor.ts`, `extension/src/background/service-worker.ts`

Queste parti usano solo API Chrome: verificate con typecheck + build + e2e manuale (Task 13). La logica decisionale è già testata (Task 9–10).

- [ ] **Step 1: Creare `extension/static/manifest.json`**

```json
{
  "manifest_version": 3,
  "name": "Copilot in Browser",
  "version": "0.1.0",
  "description": "GitHub Copilot CLI nel side panel, con lettura e controllo delle pagine.",
  "minimum_chrome_version": "116",
  "permissions": ["sidePanel", "nativeMessaging", "storage", "tabs", "scripting", "debugger", "notifications"],
  "host_permissions": ["<all_urls>"],
  "background": { "service_worker": "service-worker.js", "type": "module" },
  "side_panel": { "default_path": "sidepanel.html" },
  "action": { "default_title": "Copilot in Browser", "default_icon": "icon.png" },
  "icons": { "32": "icon.png" }
}
```

- [ ] **Step 2: Creare `extension/static/icon.png`**

Run:
```bash
node -e 'require("fs").writeFileSync("extension/static/icon.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAoUlEQVR4nO3WQQ6AIAwEQB7jxZPf8YV+E88mYHcXShvjoTftjg0gZduPElnKS9UoF4AVKmM8wyGEZzAEWRXeRawMbyLSAaAm51WbpSCo8F6wCOEAaDiBwAFIgIB4AOCvn/ksBGBHy06BAii75Ad8CxCyCNkpqNsw/CDKfRSzCHCx5vsdp7iQpACEX0pTXMtnQl77I4ARhNkbBTAYqp8CmFo3ke56AOszxRYAAAAASUVORK5CYII=", "base64"))'
```
Expected: file PNG 32×32 creato (`file extension/static/icon.png` → `PNG image data, 32 x 32`).

- [ ] **Step 3: Creare `extension/src/messages.ts`**

```ts
import type { ExtToHub, HubToExt, PermissionOption } from "../../shared/protocol";

export interface PageContext {
  url: string;
  title: string;
  text: string;
}

export type ConfirmChoice = "allow" | "always" | "deny";

export type SwToPanel =
  | { type: "hub"; msg: HubToExt }
  | { type: "hub.disconnected"; message: string }
  | { type: "user.prompt"; text: string }
  | { type: "confirm"; id: string; description: string; canAlwaysAllow: boolean }
  | { type: "permission"; id: string; requestId: number; title: string; options: PermissionOption[] }
  | { type: "request.resolved"; id: string }
  | { type: "tool.activity"; name: string; status: "running" | "done" | "denied" | "error"; detail?: string }
  | { type: "page.context.result"; context?: PageContext; error?: string };

export type PanelToSw =
  | { type: "hub"; msg: Extract<ExtToHub, { type: "session.start" | "prompt" | "cancel" }> }
  | { type: "confirm.reply"; id: string; choice: ConfirmChoice }
  | { type: "permission.reply"; id: string; requestId: number; optionId: string | null }
  | { type: "page.context" };
```

- [ ] **Step 4: Creare `extension/src/background/tool-executor.ts`**

```ts
import type { ToolResult } from "../../../shared/protocol";
import type { PageContext } from "../messages";
import { clickRef, findElements, getPageText, readPage, scrollPage, typeRef, type PageResult } from "./page-scripts";

let targetTabId: number | undefined;

const KEY_CODES: Record<string, number> = {
  Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35,
};

const text = (t: string): ToolResult => ({ ok: true, content: [{ type: "text", text: t }] });
const fromPage = (r: PageResult): ToolResult => (r.ok ? text(r.text) : { ok: false, error: r.error });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Only web pages: blocks javascript:, data:, file:, chrome: and other privileged schemes. */
export function webUrl(raw: unknown): string {
  const url = String(raw);
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    throw new Error(`URL non valido: ${url}`);
  }
  if (protocol !== "http:" && protocol !== "https:" && url !== "about:blank") throw new Error(`Schema URL non consentito: ${protocol} (solo http/https).`);
  return url;
}

export async function targetTab(): Promise<chrome.tabs.Tab> {
  if (targetTabId !== undefined) {
    try {
      return await chrome.tabs.get(targetTabId);
    } catch {
      targetTabId = undefined;
    }
  }
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) throw new Error("Nessuna tab attiva.");
  return tab;
}

async function runInTab<T>(tabId: number, func: (...args: any[]) => T, args: unknown[] = []): Promise<T> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args } as any);
  if (!res || res.result === undefined) throw new Error("Script non eseguito nella pagina.");
  return res.result as T;
}

/** Resolves when the tab finishes loading. checkNow: also resolve if it is already complete (not for navigations not yet started). */
function waitForLoad(tabId: number, checkNow: boolean, timeoutMs = 15_000): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    const listener = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (id === tabId && info.status === "complete") done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    if (checkNow) {
      chrome.tabs.get(tabId).then(
        (t) => {
          if (t.status === "complete") done();
        },
        done,
      );
    }
  });
}

async function pressKey(tabId: number, key: string): Promise<void> {
  const code = KEY_CODES[key];
  if (code === undefined) throw new Error(`Tasto non supportato: ${key}`);
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    const base = { key, code: key, windowsVirtualKeyCode: code };
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { ...base, type: "keyDown", ...(key === "Enter" ? { text: "\r" } : {}) });
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { ...base, type: "keyUp" });
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

export interface ToolTarget {
  /** Tab the call will run on (pinned across confirmation). */
  tabId?: number;
  /** URL whose domain governs the permission decision for this call. */
  url?: string;
}

export async function resolveTarget(name: string, args: Record<string, unknown>): Promise<ToolTarget> {
  if (name === "browser_tabs_list") return {};
  if (name === "browser_tab_new") return { url: String(args.url) };
  if (name === "browser_tab_select" || name === "browser_tab_close") {
    const tab = await chrome.tabs.get(Number(args.tabId));
    return { tabId: tab.id, url: tab.url };
  }
  const tab = await targetTab();
  if (name === "browser_navigate" && args.url !== "back" && args.url !== "forward") return { tabId: tab.id, url: String(args.url) };
  return { tabId: tab.id, url: tab.url };
}

export async function getPageContext(): Promise<PageContext> {
  const tab = await targetTab();
  return runInTab(tab.id!, getPageText);
}

async function captureTab(tabId: number): Promise<string> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) {
    await chrome.tabs.update(tabId, { active: true });
    await sleep(150);
  }
  try {
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 80 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(msg)) throw new Error("Troppi screenshot ravvicinati: attendi un secondo e riprova.");
    throw new Error(`Screenshot non riuscito: ${msg}`);
  }
}

/** Runs a tool on tabId (pinned by the caller) or, if omitted, on the current target tab. */
export async function executeTool(name: string, args: Record<string, unknown>, tabId?: number): Promise<ToolResult> {
  const tid = async () => tabId ?? (await targetTab()).id!;
  try {
    switch (name) {
      case "browser_tabs_list": {
        const tabs = await chrome.tabs.query({});
        const current = await targetTab().catch(() => undefined);
        return text(tabs.map((t) => `${t.id === current?.id ? "*" : " "} ${t.id}\t${t.title}\t${t.url}`).join("\n"));
      }
      case "browser_tab_select": {
        const tab = await chrome.tabs.update(Number(args.tabId), { active: true });
        if (!tab?.id) return { ok: false, error: "Tab non trovata." };
        await chrome.windows.update(tab.windowId, { focused: true });
        targetTabId = tab.id;
        return text(`Tab ${tab.id} selezionata: ${tab.title}`);
      }
      case "browser_get_page_text": {
        const p = await runInTab<PageContext>(await tid(), getPageText);
        return text(`Title: ${p.title}\nURL: ${p.url}\n\n${p.text}`);
      }
      case "browser_read_page":
        return text(await runInTab(await tid(), readPage));
      case "browser_find":
        return text(await runInTab(await tid(), findElements, [String(args.query)]));
      case "browser_screenshot": {
        const dataUrl = await captureTab(await tid());
        return { ok: true, content: [{ type: "image", mimeType: "image/jpeg", data: dataUrl.split(",")[1] }] };
      }
      case "browser_navigate": {
        if (args.url !== "back" && args.url !== "forward") webUrl(args.url);
        const id = await tid();
        const loaded = waitForLoad(id, false);
        if (args.url === "back") await chrome.tabs.goBack(id);
        else if (args.url === "forward") await chrome.tabs.goForward(id);
        else await chrome.tabs.update(id, { url: String(args.url) });
        await loaded;
        const t = await chrome.tabs.get(id);
        return text(`Pagina caricata: ${t.title} (${t.url})`);
      }
      case "browser_click": {
        const r = await runInTab(await tid(), clickRef, [String(args.ref)]);
        await sleep(500);
        return fromPage(r);
      }
      case "browser_type":
        return fromPage(await runInTab(await tid(), typeRef, [String(args.ref), String(args.text)]));
      case "browser_press_key":
        await pressKey(await tid(), String(args.key));
        await sleep(300);
        return text(`Tasto ${args.key} premuto.`);
      case "browser_scroll":
        return fromPage(await runInTab(await tid(), scrollPage, [String(args.direction ?? "down"), args.ref ? String(args.ref) : undefined]));
      case "browser_tab_new": {
        const tab = await chrome.tabs.create({ url: webUrl(args.url) });
        targetTabId = tab.id;
        await waitForLoad(tab.id!, true);
        return text(`Nuova tab ${tab.id} aperta e selezionata.`);
      }
      case "browser_tab_close": {
        const id = Number(args.tabId);
        await chrome.tabs.remove(id);
        if (targetTabId === id) targetTabId = undefined;
        return text(`Tab ${id} chiusa.`);
      }
      default:
        return { ok: false, error: `Tool sconosciuto: ${name}` };
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
```

- [ ] **Step 5: Creare `extension/src/background/service-worker.ts`**

```ts
import { HOST_NAME } from "../../../shared/constants";
import type { HubToExt, ToolResult } from "../../../shared/protocol";
import { toolByName } from "../../../shared/tools";
import type { ConfirmChoice, PanelToSw, SwToPanel } from "../messages";
import { DEFAULT_PERMISSIONS, addToAllowlist, decide, describeAction, hostOf, type PermissionState } from "./permissions";
import { executeTool, getPageContext, resolveTarget, webUrl, type ToolTarget } from "./tool-executor";

const CONFIRM_TIMEOUT_MS = 60_000;
const HISTORY_LIMIT = 2000;

let hub: chrome.runtime.Port | undefined;
let lastStatus: HubToExt | undefined;
let lastDisconnect = "Host non ancora connesso.";
let history: SwToPanel[] = [];
let confirmSeq = 0;
let permState: PermissionState = DEFAULT_PERMISSIONS;
const panels = new Set<chrome.runtime.Port>();
const pending = new Map<string, { message: SwToPanel; resolve: (v: any) => void }>();
/** Tab-changing tools: their target legitimately differs from the confirmed page. */
const NO_PAGE_RECHECK = new Set(["browser_navigate", "browser_tab_new", "browser_tab_close", "browser_tab_select"]);
let execChain: Promise<unknown> = Promise.resolve();

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
const permReady = chrome.storage.local
  .get("perm")
  .then((r) => {
    if (r.perm) permState = r.perm as PermissionState;
  })
  .catch(() => {});
chrome.storage.onChanged.addListener((changes) => {
  if (changes.perm?.newValue) permState = changes.perm.newValue as PermissionState;
});

function broadcast(m: SwToPanel): void {
  for (const p of panels) p.postMessage(m);
}

function record(m: SwToPanel): void {
  history.push(m);
  if (history.length > HISTORY_LIMIT) history.shift();
  broadcast(m);
}

function updateBadge(): void {
  chrome.action.setBadgeText({ text: pending.size ? String(pending.size) : "" });
}

function ask<T>(id: string, message: SwToPanel, timeoutMs: number, onTimeout: T): Promise<T> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (v: T) => {
      if (!pending.has(id)) return;
      clearTimeout(timer);
      pending.delete(id);
      chrome.notifications.clear(id).catch(() => {});
      broadcast({ type: "request.resolved", id });
      updateBadge();
      resolve(v);
    };
    if (timeoutMs) timer = setTimeout(() => finish(onTimeout), timeoutMs);
    pending.set(id, { message, resolve: finish });
    broadcast(message);
    updateBadge();
    if (panels.size === 0) {
      chrome.notifications.create(id, { type: "basic", iconUrl: "icon.png", title: "Copilot in Browser", message: "Copilot chiede una conferma: apri il side panel." });
    }
  });
}

/** Runs tool executions one at a time, in arrival order. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = execChain.then(fn, fn);
  execChain = run.catch(() => {});
  return run;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function pageChanged(name: string, target: ToolTarget): Promise<boolean> {
  if (NO_PAGE_RECHECK.has(name) || target.tabId === undefined) return false;
  const tab = await chrome.tabs.get(target.tabId).catch(() => undefined);
  return !tab || hostOf(tab.url) !== hostOf(target.url);
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const spec = toolByName(name);
  if (!spec) return { ok: false, error: `Tool sconosciuto: ${name}` };
  if (name === "browser_tab_new" || (name === "browser_navigate" && args.url !== "back" && args.url !== "forward")) {
    try {
      webUrl(args.url);
    } catch (e) {
      record({ type: "tool.activity", name, status: "denied", detail: errorText(e) });
      return { ok: false, error: errorText(e) };
    }
  }
  let target: ToolTarget;
  try {
    target = await resolveTarget(name, args);
  } catch (e) {
    record({ type: "tool.activity", name, status: "error", detail: errorText(e) });
    return { ok: false, error: errorText(e) };
  }
  const url = target.url;
  await permReady;
  const d = decide(permState, spec.kind, url);
  if (d.decision === "deny") {
    record({ type: "tool.activity", name, status: "denied", detail: d.reason });
    return { ok: false, error: d.reason };
  }
  let confirmed = false;
  if (d.decision === "ask") {
    const id = `c${++confirmSeq}`;
    const choice = await ask<ConfirmChoice>(id, { type: "confirm", id, description: describeAction(name, args, url), canAlwaysAllow: d.canAlwaysAllow }, CONFIRM_TIMEOUT_MS, "deny");
    if (choice === "deny") {
      record({ type: "tool.activity", name, status: "denied", detail: "Negato dall'utente" });
      return { ok: false, error: "L'utente ha negato l'azione." };
    }
    const host = hostOf(url);
    if (choice === "always" && host) {
      permState = addToAllowlist(permState, host);
      await chrome.storage.local.set({ perm: permState });
    }
    confirmed = true;
  }
  return serialized(async () => {
    // Re-check every action: an earlier queued call may have navigated the tab off the approved host.
    if (spec.kind !== "read" && (await pageChanged(name, target))) {
      const error = confirmed
        ? "La pagina è cambiata dopo la conferma; ripeti browser_read_page."
        : "La pagina è cambiata prima dell'esecuzione; ripeti browser_read_page.";
      record({ type: "tool.activity", name, status: "error", detail: error });
      return { ok: false, error };
    }
    record({ type: "tool.activity", name, status: "running" });
    const result = await executeTool(name, args, target.tabId);
    record({ type: "tool.activity", name, status: result.ok ? "done" : "error", detail: result.ok ? undefined : result.error });
    return result;
  });
}

async function onHubMessage(msg: HubToExt): Promise<void> {
  switch (msg.type) {
    case "tool.call": {
      const result = await handleToolCall(msg.name, msg.args);
      hub?.postMessage({ type: "tool.result", callId: msg.callId, result });
      break;
    }
    case "permission.request": {
      const id = `p${msg.requestId}`;
      const optionId = await ask<string | null>(id, { type: "permission", id, requestId: msg.requestId, title: msg.title, options: msg.options }, 0, null);
      hub?.postMessage({ type: "permission.reply", requestId: msg.requestId, optionId });
      break;
    }
    case "permission.cancelled":
      // copilot withdrew the request (cancel/exit): drop the card; the hub ignores the resulting reply.
      pending.get(`p${msg.requestId}`)?.resolve(null);
      break;
    case "status":
      lastStatus = msg;
      broadcast({ type: "hub", msg });
      break;
    default:
      record({ type: "hub", msg });
  }
}

function connectHub(): void {
  if (hub) return;
  const port = chrome.runtime.connectNative(HOST_NAME);
  hub = port;
  port.onMessage.addListener((msg: HubToExt) => void onHubMessage(msg));
  port.onDisconnect.addListener(() => {
    lastDisconnect = chrome.runtime.lastError?.message ?? "Host terminato.";
    hub = undefined;
    lastStatus = undefined;
    // Nobody can receive the answers any more: deny pending confirmations, drop permission cards.
    for (const [id, entry] of [...pending]) entry.resolve(id.startsWith("c") ? "deny" : null);
    broadcast({ type: "hub.disconnected", message: lastDisconnect });
  });
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "sidepanel") return;
  panels.add(port);
  connectHub();
  if (lastStatus) port.postMessage({ type: "hub", msg: lastStatus } satisfies SwToPanel);
  for (const m of history) port.postMessage(m);
  for (const e of pending.values()) port.postMessage(e.message);
  port.onDisconnect.addListener(() => panels.delete(port));
  port.onMessage.addListener(async (m: PanelToSw) => {
    switch (m.type) {
      case "hub":
        if (!hub) {
          port.postMessage({ type: "hub.disconnected", message: lastDisconnect } satisfies SwToPanel);
          return;
        }
        if (m.msg.type === "session.start") {
          // another panel already started a session: ignore the duplicate.
          if (lastStatus?.type === "status" && lastStatus.copilot === "starting") return;
          history = [];
        }
        if (m.msg.type === "prompt") {
          const first = m.msg.blocks[0];
          record({ type: "user.prompt", text: first?.type === "text" ? first.text : "" });
        }
        hub.postMessage(m.msg);
        break;
      case "confirm.reply":
        pending.get(m.id)?.resolve(m.choice);
        break;
      case "permission.reply":
        pending.get(m.id)?.resolve(m.optionId);
        break;
      case "page.context":
        try {
          port.postMessage({ type: "page.context.result", context: await getPageContext() } satisfies SwToPanel);
        } catch (e) {
          port.postMessage({ type: "page.context.result", error: e instanceof Error ? e.message : String(e) } satisfies SwToPanel);
        }
        break;
    }
  });
});

chrome.notifications.onClicked.addListener((id) => chrome.notifications.clear(id));

// Keep the hub (and thus terminal MCP access) alive while Chrome runs.
chrome.runtime.onStartup.addListener(connectHub);
chrome.runtime.onInstalled.addListener(connectHub);
connectHub();
```

Nota: se l'host non è installato, `connectNative` provoca subito `onDisconnect` con "Specified native messaging host not found."; il side panel mostrerà le istruzioni (Task 12) e ritenterà alla riapertura.

- [ ] **Step 6: Typecheck**

Run: `npx tsc --noEmit`
Expected: exit 0. Se `@types/chrome` segnala firme diverse (es. `executeScript`), adattare i cast localmente senza cambiare il comportamento.

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat(ext): manifest, tool executor and service worker"
```

---
### Task 11b: Overlay "Copilot sta lavorando qui" e cursore animato

Indicatore visivo nella pagina mentre Copilot agisce (come Claude in Chrome):
- bordo luminoso viola attorno al viewport + pill in alto al centro con l'icona Copilot e il testo **"Copilot sta lavorando qui"**;
- un **cursore animato** che si sposta (transizione ~450 ms) sull'elemento bersaglio prima dell'azione, con un'etichetta ("Clic", "Digitazione", "Scorrimento giù", …) e un'onda al clic;
- l'overlay sparisce a fine risposta (`prompt.done` / `prompt.error`) o dopo 15 s senza tool (uso da terminale; il timer riparte a fine di ogni tool); è nascosto durante gli screenshot (anche sulla tab catturata) e la cattura attende un frame fresco. Lato pagina c'è un TTL di 20 s rinnovato a ogni `overlayShow`: se il service worker si riavvia o l'estensione viene ricaricata, l'overlay orfano sparisce da solo.

L'overlay vive in uno Shadow DOM (stili isolati) dentro un custom element `<cib-agent-overlay>`, con `pointer-events: none`, `position: fixed`, `inset: 0`, z-index massimo e `display: block` impostati `!important` (e `:host, * { pointer-events: none !important; }` nello shadow), il cursore punta all'elemento tramite la mappa `__cibRefs` (stesso controllo di `clickRef`), agganciato a `document.documentElement` (fuori da `body`, quindi non finisce in `getPageText`/`readPage`). Rispetta `prefers-reduced-motion` (niente attesa di 450 ms in quel caso).

**Files:**
- Create: `extension/src/background/overlay-labels.ts`, `extension/src/background/overlay-page.ts`, `extension/src/background/overlay.ts`
- Modify: `extension/src/background/tool-executor.ts` (screenshot), `extension/src/background/service-worker.ts` (show prima del tool, hide a fine prompt)
- Test: `test/overlay-labels.test.ts`, `test/overlay-page.test.ts`

- [ ] **Step 1: Test che fallisce per le etichette**

`test/overlay-labels.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { overlayView } from "../extension/src/background/overlay-labels";

describe("overlayView", () => {
  it("targets the ref for element actions", () => {
    expect(overlayView("browser_click", { ref: "e3" })).toEqual({ label: "Clic", ref: "e3", click: true });
    expect(overlayView("browser_type", { ref: "e1", text: "x" })).toEqual({ label: "Digitazione", ref: "e1", click: true });
  });

  it("describes scroll, keys and navigation", () => {
    expect(overlayView("browser_scroll", { direction: "up" })).toEqual({ label: "Scorrimento su", ref: null, click: false });
    expect(overlayView("browser_scroll", {})).toEqual({ label: "Scorrimento giù", ref: null, click: false });
    expect(overlayView("browser_scroll", { ref: "e9" })).toEqual({ label: "Scorrimento", ref: "e9", click: false });
    expect(overlayView("browser_press_key", { key: "Enter" })).toEqual({ label: "Tasto Enter", ref: null, click: false });
    expect(overlayView("browser_navigate", { url: "back" })?.label).toBe("Indietro");
    expect(overlayView("browser_navigate", { url: "https://a.it" })?.label).toBe("Navigazione");
    expect(overlayView("browser_read_page", {})?.label).toBe("Lettura della pagina");
    expect(overlayView("browser_find", { query: "Invia" })?.label).toBe("Ricerca: Invia");
  });

  it("rejects malformed refs and skips tab-level tools", () => {
    expect(overlayView("browser_click", { ref: "x\"]" })?.ref).toBeNull();
    for (const n of ["browser_tabs_list", "browser_tab_select", "browser_tab_new", "browser_tab_close", "browser_screenshot"]) {
      expect(overlayView(n, {})).toBeNull();
    }
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/overlay-labels.test.ts`
Expected: FAIL (modulo `overlay-labels` inesistente).

- [ ] **Step 3: Implementare `extension/src/background/overlay-labels.ts`**

```ts
export interface OverlayView {
  label: string;
  ref: string | null;
  click: boolean;
}

const SCROLL: Record<string, string> = { up: "su", down: "giù" };

function refOf(args: Record<string, unknown>): string | null {
  return typeof args.ref === "string" && /^e\d+$/.test(args.ref) ? args.ref : null;
}

/** What the in-page overlay shows for a tool call; null = no overlay (tab-level tools, screenshots). */
export function overlayView(name: string, args: Record<string, unknown>): OverlayView | null {
  switch (name) {
    case "browser_click":
      return { label: "Clic", ref: refOf(args), click: true };
    case "browser_type":
      return { label: "Digitazione", ref: refOf(args), click: true };
    case "browser_scroll": {
      const ref = refOf(args);
      if (ref) return { label: "Scorrimento", ref, click: false };
      return { label: `Scorrimento ${SCROLL[String(args.direction)] ?? "giù"}`, ref: null, click: false };
    }
    case "browser_press_key":
      return { label: `Tasto ${String(args.key)}`, ref: null, click: false };
    case "browser_navigate":
      return { label: args.url === "back" ? "Indietro" : args.url === "forward" ? "Avanti" : "Navigazione", ref: null, click: false };
    case "browser_read_page":
    case "browser_get_page_text":
      return { label: "Lettura della pagina", ref: null, click: false };
    case "browser_find":
      return { label: `Ricerca: ${String(args.query).slice(0, 40)}`, ref: null, click: false };
    default:
      return null;
  }
}
```

- [ ] **Step 4: Verificare che passi**

Run: `npx vitest run test/overlay-labels.test.ts`
Expected: PASS (3 test).

- [ ] **Step 5: Test che fallisce per gli script di pagina dell'overlay**

`test/overlay-page.test.ts`:
```ts
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overlayHide, overlayShow } from "../extension/src/background/overlay-page";
import { findElements, getPageText, readPage } from "../extension/src/background/page-scripts";

const host = () => document.getElementById("cib-agent-overlay");
const shadow = () => host()!.shadowRoot!;

type RefWindow = { __cibRefs?: Map<string, Element> };

beforeEach(() => {
  document.body.innerHTML = '<button data-cib-ref="e1">Invia</button>';
  (window as unknown as RefWindow).__cibRefs = new Map([["e1", document.querySelector("button")!]]);
});
afterEach(() => {
  host()?.remove();
  delete (window as unknown as RefWindow).__cibRefs;
  vi.useRealTimers();
});

describe("overlayShow", () => {
  it("creates one shadow host with the pill title and the action label", () => {
    overlayShow("Clic", null, false, "Copilot sta lavorando qui");
    overlayShow("Digitazione", null, false, "Copilot sta lavorando qui");
    expect(document.querySelectorAll("#cib-agent-overlay")).toHaveLength(1);
    expect(host()!.parentElement).toBe(document.documentElement);
    expect(shadow().querySelector(".title")!.textContent).toBe("Copilot sta lavorando qui");
    expect(shadow().querySelector(".label")!.textContent).toBe("Digitazione");
    expect(document.body.textContent).not.toContain("Copilot");
  });

  it("uses a custom-element host with !important click-through styles", () => {
    overlayShow("Clic", null, false, "t");
    const h = host()!;
    expect(h.localName).toBe("cib-agent-overlay");
    expect(h.style.getPropertyValue("pointer-events")).toBe("none");
    expect(h.style.getPropertyPriority("pointer-events")).toBe("important");
    expect(h.style.getPropertyPriority("z-index")).toBe("important");
    expect(shadow().querySelector("style")!.textContent).toContain(":host, * { pointer-events: none !important; }");
  });

  it("fades out and removes itself after the TTL when not refreshed", () => {
    vi.useFakeTimers();
    overlayShow("Clic", null, false, "t");
    vi.advanceTimersByTime(15_000);
    overlayShow("Clic", null, false, "t"); // refresh resets the TTL
    vi.advanceTimersByTime(19_000);
    expect(host()).not.toBeNull();
    vi.advanceTimersByTime(1_000);
    expect(host()!.style.opacity).toBe("0");
    vi.advanceTimersByTime(400);
    expect(host()).toBeNull();
  });

  it("reports prefers-reduced-motion", () => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce") })) as unknown as typeof window.matchMedia;
    try {
      expect(overlayShow("Clic", null, false, "t").reducedMotion).toBe(true);
    } finally {
      window.matchMedia = orig;
    }
  });

  it("moves the cursor to the centre of the referenced element", () => {
    const btn = document.querySelector("button")!;
    btn.getBoundingClientRect = () => ({ left: 100, top: 200, width: 40, height: 20, right: 140, bottom: 220, x: 100, y: 200, toJSON() {} }) as DOMRect;
    const pos = overlayShow("Clic", "e1", true, "t");
    expect(pos).toMatchObject({ x: 120, y: 210 });
    const cursor = shadow().querySelector<HTMLElement>(".cursor")!;
    expect(cursor.style.transform).toBe("translate(120px, 210px)");
    expect(cursor.classList.contains("click")).toBe(true);
  });

  it("falls back to the viewport centre for missing refs", () => {
    const pos = overlayShow("Scorrimento giù", "e99", false, "t");
    expect(pos).toMatchObject({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight * 0.6) });
    expect(shadow().querySelector(".cursor")!.classList.contains("click")).toBe(false);
  });

  it("ignores stale refs (re-tagged or detached elements)", () => {
    const btn = document.querySelector("button")!;
    btn.getBoundingClientRect = () => ({ left: 100, top: 200, width: 40, height: 20, right: 140, bottom: 220, x: 100, y: 200, toJSON() {} }) as DOMRect;
    btn.setAttribute("data-cib-ref", "e7");
    const centre = { x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight * 0.6) };
    expect(overlayShow("Clic", "e1", true, "t")).toMatchObject(centre);
    btn.setAttribute("data-cib-ref", "e1");
    btn.remove();
    expect(overlayShow("Clic", "e1", true, "t")).toMatchObject(centre);
  });
});

describe("page reading with the overlay shown", () => {
  it("never reports overlay content", () => {
    overlayShow("Clic", "e1", true, "Copilot sta lavorando qui");
    expect(readPage()).not.toContain("Copilot");
    expect(getPageText().text).not.toContain("Copilot");
    expect(findElements("Copilot")).toBe("Nessun elemento trovato per: Copilot");
    expect(findElements("#cib-agent-overlay")).toBe("Nessun elemento trovato per: #cib-agent-overlay");
  });
});

describe("overlayHide", () => {
  it("removes immediately and resolves true after a fresh frame", async () => {
    overlayShow("Clic", null, false, "t");
    const p = overlayHide(true);
    expect(host()).toBeNull();
    await expect(p).resolves.toBe(true);
  });

  it("fades out then removes", () => {
    vi.useFakeTimers();
    overlayShow("Clic", null, false, "t");
    overlayHide(false);
    expect(host()!.style.opacity).toBe("0");
    vi.advanceTimersByTime(400);
    expect(host()).toBeNull();
  });

  it("is a no-op without overlay", async () => {
    await expect(overlayHide(true)).resolves.toBe(false);
  });
});
```

- [ ] **Step 6: Verificare che fallisca**

Run: `npx vitest run test/overlay-page.test.ts`
Expected: FAIL (modulo `overlay-page` inesistente).

- [ ] **Step 7: Implementare `extension/src/background/overlay-page.ts`**

Le funzioni vengono serializzate da `executeScript`: niente import né variabili di modulo, tutto inline.

```ts
/** Injected via chrome.scripting.executeScript: must stay self-contained. */
export function overlayShow(
  label: string,
  ref: string | null,
  click: boolean,
  title: string,
): { x: number; y: number; reducedMotion: boolean } {
  const HOST_ID = "cib-agent-overlay";
  const TAG = "cib-agent-overlay";
  const TTL_MS = 20_000;
  let host = document.getElementById(HOST_ID) as HTMLElement | null;
  if (host && (!host.shadowRoot || host.localName !== TAG)) {
    host.remove();
    host = null;
  }
  if (!host) {
    host = document.createElement(TAG);
    host.id = HOST_ID;
    host.setAttribute("aria-hidden", "true");
    const important: [string, string][] = [
      ["all", "initial"],
      ["display", "block"],
      ["position", "fixed"],
      ["inset", "0"],
      ["pointer-events", "none"],
      ["z-index", "2147483647"],
      ["opacity", "1"],
      ["transition", "opacity .3s"],
    ];
    for (const [prop, value] of important) host.style.setProperty(prop, value, "important");
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
<style>
  :host, * { pointer-events: none !important; }
  .frame { position: fixed; inset: 0; box-shadow: inset 0 0 0 2px rgba(137,87,229,.85), inset 0 0 28px rgba(137,87,229,.35); }
  .frame::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 4px; background: linear-gradient(90deg,#6e40c9,#bf8bff,#6e40c9); }
  .pill { position: fixed; top: 0; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 8px;
    padding: 10px 20px 12px; border-radius: 0 0 14px 14px; background: linear-gradient(135deg,#6e40c9,#8957e5);
    color: #fff; font: 600 14px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 4px 16px rgba(110,64,201,.45); }
  .pill svg { width: 18px; height: 18px; animation: bob 1.6s ease-in-out infinite; }
  .cursor { position: fixed; left: 0; top: 0; transition: transform .45s cubic-bezier(.22,.8,.3,1); will-change: transform; }
  .cursor svg { width: 22px; height: 22px; display: block; filter: drop-shadow(0 1px 2px rgba(0,0,0,.35)); }
  .label { position: absolute; left: 18px; top: 22px; white-space: nowrap; padding: 4px 10px; border-radius: 10px;
    background: #8957e5; color: #fff; font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
  .cursor.click::after { content: ""; position: absolute; left: -14px; top: -14px; width: 28px; height: 28px; border-radius: 50%;
    border: 2px solid #bf8bff; opacity: 0; animation: ripple .5s ease-out .45s; }
  @keyframes ripple { from { transform: scale(.3); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }
  @keyframes bob { 50% { transform: translateY(-2px); } }
  @media (prefers-reduced-motion: reduce) { .cursor { transition: none; } .pill svg, .cursor.click::after { animation: none; } }
</style>
<div class="frame"></div>
<div class="pill">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 13.5c0-4.4 3.6-7.5 8-7.5s8 3.1 8 7.5V17c0 1.7-3.6 3-8 3s-8-1.3-8-3z"/>
    <rect x="6.5" y="10" width="4.5" height="4" rx="1.6"/><rect x="13" y="10" width="4.5" height="4" rx="1.6"/>
    <path d="M10 17.2h4"/>
  </svg>
  <span class="title"></span>
</div>
<div class="cursor">
  <svg viewBox="0 0 24 24"><path d="M3 2l7.5 19 2.6-7.9L21 10.5z" fill="#8957e5" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>
  <span class="label"></span>
</div>`;
    document.documentElement.append(host);
    const start = root.querySelector<HTMLElement>(".cursor")!;
    start.style.transform = `translate(${Math.round(window.innerWidth / 2)}px, ${Math.round(window.innerHeight / 2)}px)`;
  }
  const h = host;
  clearTimeout(Number(h.dataset.hideTimer));
  delete h.dataset.hideTimer;
  h.style.setProperty("opacity", "1", "important");
  // Self-destruct if the service worker stops driving it (SW restart, extension reload).
  clearTimeout(Number(h.dataset.ttlTimer));
  h.dataset.ttlTimer = String(
    setTimeout(() => {
      h.style.setProperty("opacity", "0", "important");
      h.dataset.hideTimer = String(setTimeout(() => h.remove(), 300));
    }, TTL_MS),
  );
  const root = host.shadowRoot!;
  root.querySelector(".title")!.textContent = title;
  root.querySelector(".label")!.textContent = label;

  let x = Math.round(window.innerWidth / 2);
  let y = Math.round(window.innerHeight * 0.6);
  const refs = (window as unknown as { __cibRefs?: Map<string, Element> }).__cibRefs;
  const el = ref ? refs?.get(ref) : undefined;
  if (el && el.isConnected && el.getAttribute("data-cib-ref") === ref) {
    el.scrollIntoView?.({ block: "center", inline: "nearest" });
    const r = el.getBoundingClientRect();
    x = Math.round(r.left + r.width / 2);
    y = Math.round(r.top + r.height / 2);
  }
  const cursor = root.querySelector<HTMLElement>(".cursor")!;
  cursor.classList.remove("click");
  void cursor.offsetWidth; // restart the ripple animation
  if (click) cursor.classList.add("click");
  cursor.style.transform = `translate(${x}px, ${y}px)`;
  const reducedMotion = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  return { x, y, reducedMotion };
}

/**
 * Injected via chrome.scripting.executeScript: must stay self-contained.
 * Resolves true if an overlay was removed; on immediate removal it resolves only after a fresh frame
 * has been painted (double rAF, with a timeout fallback when rAF is throttled) so screenshots are clean.
 */
export function overlayHide(immediate: boolean): Promise<boolean> {
  const host = document.getElementById("cib-agent-overlay") as HTMLElement | null;
  if (!host) return Promise.resolve(false);
  clearTimeout(Number(host.dataset.ttlTimer));
  if (!immediate) {
    host.style.setProperty("opacity", "0", "important");
    host.dataset.hideTimer = String(setTimeout(() => host.remove(), 300));
    return Promise.resolve(true);
  }
  clearTimeout(Number(host.dataset.hideTimer));
  host.remove();
  return new Promise((resolve) => {
    const done = () => resolve(true);
    setTimeout(done, 100);
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(done));
  });
}
```

- [ ] **Step 8: Verificare che passi**

Run: `npx vitest run test/overlay-page.test.ts test/overlay-labels.test.ts`
Expected: PASS (14 test). Se happy-dom non supporta `attachShadow` o `offsetWidth`, aggiornare happy-dom (`npm i -D happy-dom@latest`); non rimuovere lo Shadow DOM.

- [ ] **Step 9: Creare `extension/src/background/overlay.ts`** (controller nel service worker)

```ts
import type { OverlayView } from "./overlay-labels";
import { overlayHide, overlayShow } from "./overlay-page";

export const OVERLAY_TITLE = "Copilot sta lavorando qui";
const MOVE_MS = 450;
const IDLE_HIDE_MS = 15_000;

let overlayTabId: number | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

async function run<T>(tabId: number, func: (...a: any[]) => T, args: unknown[]): Promise<Awaited<T> | undefined> {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args } as any);
  return res?.result as Awaited<T> | undefined;
}

/** Show/move the in-page overlay, then wait for the cursor animation. Never throws (chrome:// pages etc.). */
export async function showOverlay(tabId: number, view: OverlayView): Promise<void> {
  clearTimeout(idleTimer);
  if (overlayTabId !== undefined && overlayTabId !== tabId) await run(overlayTabId, overlayHide, [true]).catch(() => {});
  overlayTabId = tabId;
  try {
    const shown = await run(tabId, overlayShow, [view.label, view.ref, view.click, OVERLAY_TITLE]);
    if (shown && !shown.reducedMotion) await new Promise((r) => setTimeout(r, MOVE_MS));
  } catch {
    // Page not scriptable: act without overlay.
  }
}

/** (Re)start the idle timer that fades the overlay out; call after each tool finishes. */
export function armIdle(): void {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => void hideOverlay(), IDLE_HIDE_MS);
}

/**
 * Hide the overlay on the tracked tab and, if given, on tabId too.
 * Resolves true if something was removed (for immediate hides, after a fresh frame was painted).
 */
export async function hideOverlay(immediate = false, tabId?: number): Promise<boolean> {
  clearTimeout(idleTimer);
  const tabs = new Set([overlayTabId, tabId].filter((t): t is number => t !== undefined));
  if (!immediate) overlayTabId = undefined;
  const removed = await Promise.all([...tabs].map((t) => run(t, overlayHide, [immediate]).catch(() => false)));
  return removed.some(Boolean);
}
```

- [ ] **Step 10: Nascondere l'overlay durante lo screenshot** — in `extension/src/background/tool-executor.ts`

Aggiungere l'import:
```ts
import { hideOverlay } from "./overlay";
```
e nel `case "browser_screenshot"` (che usa `captureTab`: JPEG q80, attesa 150 ms dopo l'attivazione, errori di quota mappati) rimuovere l'overlay (sulla tab tracciata e su quella catturata) prima della cattura; `overlayHide(true)` risolve solo dopo un frame fresco (doppio `requestAnimationFrame`, fallback 100 ms):
```ts
      case "browser_screenshot": {
        const id = await tid();
        await hideOverlay(true, id);
        const dataUrl = await captureTab(id);
        return { ok: true, content: [{ type: "image", mimeType: "image/jpeg", data: dataUrl.split(",")[1] }] };
      }
```

- [ ] **Step 11: Collegare l'overlay nel service worker** — `extension/src/background/service-worker.ts`

Aggiungere gli import:
```ts
import { armIdle, hideOverlay, showOverlay } from "./overlay";
import { overlayView } from "./overlay-labels";
```
In `handleToolCall`, dentro `serialized(...)` (quindi sulla tab fissata `target.tabId`, dopo il controllo `pageChanged`), sostituire
```ts
    record({ type: "tool.activity", name, status: "running" });
    const result = await executeTool(name, args, target.tabId);
```
con
```ts
    record({ type: "tool.activity", name, status: "running" });
    const view = overlayView(name, args);
    if (view && target.tabId !== undefined) await showOverlay(target.tabId, view);
    const result = await executeTool(name, args, target.tabId);
    armIdle();
```
In `onHubMessage`, sostituire il ramo `default:` con:
```ts
    case "prompt.done":
    case "prompt.error":
      void hideOverlay();
      record({ type: "hub", msg });
      break;
    default:
      record({ type: "hub", msg });
```
e nel `case "status":` aggiungere come prima riga `if (msg.copilot !== "ready") void hideOverlay();`.
Nel listener `port.onDisconnect` di `connectHub` aggiungere `void hideOverlay();` subito dopo `lastStatus = undefined;`.

- [ ] **Step 12: Typecheck, test e build**

Run: `npx tsc --noEmit && npx vitest run && npx esbuild extension/src/background/service-worker.ts --bundle --format=esm --target=chrome116 --outfile=dist-check/sw.js && rm -rf dist-check` (`node scripts/build.mjs` richiede il side panel del Task 12)
Expected: exit 0, tutti i test verdi.

- [ ] **Step 13: Commit**

```bash
git add extension/src/background/overlay*.ts extension/src/background/tool-executor.ts extension/src/background/service-worker.ts test/overlay-*.test.ts
git commit -m "feat(extension): in-page agent overlay with animated cursor"
```

### Task 12: Side panel

**Files:**
- Create: `extension/src/sidepanel/markdown.ts`, `extension/src/sidepanel/updates.ts`, `extension/src/sidepanel/sidepanel.ts`, `extension/static/sidepanel.html`, `extension/static/sidepanel.css`
- Test: `test/sidepanel.test.ts`

- [ ] **Step 1: Test che fallisce**

`test/sidepanel.test.ts` (ambiente happy-dom: il markdown produce nodi DOM, non stringhe HTML):

```ts
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../extension/src/sidepanel/markdown";
import { describeUpdate } from "../extension/src/sidepanel/updates";

const html = (src: string) => {
  const div = document.createElement("div");
  div.append(renderMarkdown(src));
  return div;
};

describe("renderMarkdown", () => {
  it("never turns input into markup", () => {
    const div = html('<img src=x onerror="a()"> **<b>x</b>** `<i>`');
    expect(div.querySelector("img, b, i")).toBeNull();
    expect(div.textContent).toBe('<img src=x onerror="a()"> <b>x</b> <i>');
  });

  it("renders fences, including an unclosed fence while streaming", () => {
    expect(html("a\n```js\nx<1\n```\nb").innerHTML).toBe("a<br><pre><code>x&lt;1</code></pre><br>b");
    expect(html("```\ncode").innerHTML).toBe("<pre><code>code</code></pre>");
  });

  it("renders inline code, bold and http links only", () => {
    expect(html("`x` **b** [l](https://a.it)").innerHTML).toBe(
      '<code>x</code> <strong>b</strong> <a href="https://a.it" target="_blank" rel="noopener noreferrer">l</a>',
    );
    for (const bad of ["[l](javascript:alert(1))", "[l](data:text/html,x)", "[l](JAVASCRIPT:x)"]) {
      const div = html(bad);
      expect(div.querySelector("a")).toBeNull();
      expect(div.textContent).toBe(bad);
    }
  });
});

describe("describeUpdate", () => {
  it("maps ACP session updates", () => {
    expect(describeUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } })).toEqual({ kind: "agent-text", text: "hi" });
    expect(describeUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Read file", status: "pending" })).toEqual({ kind: "tool", id: "t1", title: "Read file", status: "pending" });
    expect(describeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" })).toEqual({ kind: "tool", id: "t1", title: undefined, status: "completed" });
    expect(describeUpdate({ sessionUpdate: "plan", entries: [{ content: "a", status: "pending", priority: "high" }] })).toEqual({ kind: "plan", entries: [{ content: "a", status: "pending" }] });
    expect(describeUpdate({ sessionUpdate: "notice", text: "n" })).toEqual({ kind: "notice", text: "n" });
    expect(describeUpdate({ sessionUpdate: "available_commands_update" })).toBeNull();
  });
});

class FakePort {
  sent: unknown[] = [];
  throwOnPost = false;
  private msgListeners: ((m: unknown) => void)[] = [];
  private discListeners: (() => void)[] = [];
  onMessage = { addListener: (f: (m: unknown) => void) => this.msgListeners.push(f) };
  onDisconnect = { addListener: (f: () => void) => this.discListeners.push(f) };
  postMessage(m: unknown): void {
    if (this.throwOnPost) throw new Error("Attempting to use a disconnected port object");
    this.sent.push(m);
  }
  emit(m: unknown): void {
    for (const f of this.msgListeners) f(m);
  }
  disconnect(): void {
    for (const f of this.discListeners) f();
  }
}

describe("side panel connection", () => {
  let ports: FakePort[];
  const last = () => ports[ports.length - 1]!;
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    ports = [];
    const html = readFileSync("extension/static/sidepanel.html", "utf8");
    document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
    vi.stubGlobal("chrome", {
      runtime: {
        id: "ext",
        lastError: undefined,
        connect: vi.fn(() => {
          ports.push(new FakePort());
          return last();
        }),
      },
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) }, onChanged: { addListener: vi.fn() } },
    });
    await import("../extension/src/sidepanel/sidepanel");
    last().emit({ type: "hub", msg: { type: "status", copilot: "ready" } });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("resets state, resolves a pending page context and reconnects after a disconnect", async () => {
    last().emit({ type: "user.prompt", text: "ciao" });
    last().emit({ type: "hub", msg: { type: "prompt.done", stopReason: "end_turn" } });
    last().emit({ type: "confirm", id: "c1", description: "Leggi", canAlwaysAllow: false });
    expect(el("requests").children).toHaveLength(1);

    el<HTMLInputElement>("attach").checked = true;
    el<HTMLTextAreaElement>("input").value = "riassumi";
    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(last().sent).toContainEqual({ type: "page.context" }));
    expect(el<HTMLButtonElement>("send").disabled).toBe(true);

    last().disconnect();
    await vi.waitFor(() => expect(el("messages").textContent).toContain("Impossibile allegare la pagina"));
    expect(el("messages").textContent).not.toContain("ciao");
    expect(el("requests").children).toHaveLength(0);
    expect(el("status").textContent).toContain("riconnessione");
    // Not resent to the new service worker, and the user's text is kept.
    expect(last().sent.some((m) => (m as { type: string }).type === "hub")).toBe(false);
    expect(el<HTMLTextAreaElement>("input").value).toBe("riassumi");

    vi.advanceTimersByTime(500);
    expect(ports).toHaveLength(2);
    last().emit({ type: "hub", msg: { type: "status", copilot: "ready" } });
    expect(el<HTMLButtonElement>("send").disabled).toBe(false);
  });

  it("backs off when the service worker keeps disconnecting", () => {
    const delays = [500, 1000, 2000, 4000, 5000, 5000];
    for (const [i, d] of delays.entries()) {
      last().disconnect();
      vi.advanceTimersByTime(d - 1);
      expect(ports).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(ports).toHaveLength(i + 2);
    }
  });

  it("reports a post on a dead port and reconnects", async () => {
    last().throwOnPost = true;
    el<HTMLButtonElement>("new-session").click();
    await vi.waitFor(() => expect(el("messages").textContent).toContain("Messaggio non inviato"));
    expect(el("status").textContent).toContain("riconnessione");
    vi.advanceTimersByTime(500);
    expect(ports).toHaveLength(2);
  });
});
```

- [ ] **Step 2: Verificare che fallisca**

Run: `npx vitest run test/sidepanel.test.ts`
Expected: FAIL (moduli non trovati).

- [ ] **Step 3: Implementare `extension/src/sidepanel/markdown.ts`**

Il markdown costruisce nodi DOM: il testo non fidato finisce solo in text node (niente `innerHTML`); i link sono ammessi solo con protocollo `http:`/`https:`, altrimenti restano testo.

```ts
// Minimal, XSS-safe markdown: builds DOM nodes, untrusted text only ever lands in text nodes.
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^\s)]+)\)/g;

function isWebUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function appendText(parent: Node, text: string): void {
  text.split("\n").forEach((line, i) => {
    if (i > 0) parent.appendChild(document.createElement("br"));
    if (line) parent.appendChild(document.createTextNode(line));
  });
}

function appendInline(parent: Node, text: string): void {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const [whole, code, bold, label, href] = m;
    if (label !== undefined && !isWebUrl(href)) continue;
    appendText(parent, text.slice(last, m.index));
    last = m.index + whole.length;
    if (code !== undefined) {
      const el = document.createElement("code");
      el.textContent = code;
      parent.appendChild(el);
    } else if (bold !== undefined) {
      const el = document.createElement("strong");
      appendInline(el, bold);
      parent.appendChild(el);
    } else {
      const a = document.createElement("a");
      a.setAttribute("href", href);
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = label;
      parent.appendChild(a);
    }
  }
  appendText(parent, text.slice(last));
}

/** Renders text, `code`, **bold**, http(s) links and ``` fences (an unclosed fence is rendered while streaming). */
export function renderMarkdown(src: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  src.split("```").forEach((part, i) => {
    if (i % 2 === 0) {
      appendInline(frag, part);
      return;
    }
    const nl = part.indexOf("\n");
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = (nl >= 0 ? part.slice(nl + 1) : part).replace(/\n$/, "");
    pre.appendChild(code);
    frag.appendChild(pre);
  });
  return frag;
}
```

- [ ] **Step 4: Implementare `extension/src/sidepanel/updates.ts`**

```ts
import type { SessionUpdate } from "../../../shared/protocol";

export type UpdateView =
  | { kind: "agent-text"; text: string }
  | { kind: "tool"; id: string; title?: string; status?: string }
  | { kind: "plan"; entries: { content: string; status: string }[] }
  | { kind: "notice"; text: string }
  | null;

export function describeUpdate(u: SessionUpdate): UpdateView {
  const content = u.content as { type?: string; text?: string } | undefined;
  switch (u.sessionUpdate) {
    case "agent_message_chunk":
      return content?.type === "text" ? { kind: "agent-text", text: content.text ?? "" } : null;
    case "tool_call":
    case "tool_call_update":
      return { kind: "tool", id: String(u.toolCallId), title: u.title as string | undefined, status: u.status as string | undefined };
    case "plan":
      return { kind: "plan", entries: ((u.entries as { content: unknown; status: unknown }[]) ?? []).map((e) => ({ content: String(e.content), status: String(e.status) })) };
    case "notice":
      return { kind: "notice", text: String(u.text) };
    default:
      return null;
  }
}
```

- [ ] **Step 5: Verificare che passi**

Run: `npx vitest run test/sidepanel.test.ts`
Expected: PASS (4 test).

- [ ] **Step 6: Creare `extension/static/sidepanel.html`**

```html
<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8">
  <title>Copilot</title>
  <link rel="stylesheet" href="sidepanel.css">
</head>
<body>
  <header>
    <span id="status" class="status">Connessione…</span>
    <select id="mode" title="Permessi sulle pagine">
      <option value="readonly">Sola lettura</option>
      <option value="ask">Chiedi</option>
      <option value="auto">Automatico</option>
    </select>
    <button id="new-session" type="button">Nuova sessione</button>
  </header>
  <details id="settings">
    <summary>Impostazioni</summary>
    <label>Cartella di lavoro <input id="cwd" placeholder="(home utente)"></label>
    <div>Siti consentiti (modalità Automatico):</div>
    <ul id="allowlist"></ul>
  </details>
  <div id="banner" hidden></div>
  <main id="messages"></main>
  <div id="requests"></div>
  <form id="composer">
    <label class="attach"><input type="checkbox" id="attach"> Allega pagina corrente</label>
    <textarea id="input" rows="3" placeholder="Chiedi a Copilot… (Invio per inviare, Shift+Invio per andare a capo)"></textarea>
    <div class="row">
      <button type="button" id="stop" hidden>Stop</button>
      <button type="submit" id="send" disabled>Invia</button>
    </div>
  </form>
  <script type="module" src="sidepanel.js"></script>
</body>
</html>
```

- [ ] **Step 7: Creare `extension/static/sidepanel.css`**

```css
:root { color-scheme: light dark; --bg: #fff; --fg: #1f2328; --muted: #656d76; --border: #d0d7de; --accent: #0969da; --user: #ddf4ff; --card: #fff8c5; --err: #cf222e; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #e6edf3; --muted: #8d96a0; --border: #30363d; --accent: #58a6ff; --user: #12263a; --card: #2e2a12; --err: #f85149; } }
* { box-sizing: border-box; }
body { margin: 0; height: 100vh; display: flex; flex-direction: column; font: 13px/1.45 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
header { display: flex; gap: 6px; align-items: center; padding: 6px 8px; border-bottom: 1px solid var(--border); }
.status { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
.status.ready { color: #1a7f37; } .status.error, .status.exited { color: var(--err); }
#settings { padding: 4px 8px; border-bottom: 1px solid var(--border); }
#settings input { width: 100%; }
#allowlist { margin: 4px 0; padding-left: 18px; }
#allowlist button { margin-left: 6px; font-size: 11px; }
#banner { padding: 8px; background: var(--card); border-bottom: 1px solid var(--border); white-space: pre-wrap; }
#messages { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
.msg { padding: 6px 8px; border-radius: 8px; overflow-wrap: anywhere; }
.msg.user { background: var(--user); align-self: flex-end; max-width: 90%; white-space: pre-wrap; }
.msg.agent a { color: var(--accent); }
.msg.agent pre { background: rgba(127,127,127,.12); padding: 6px; border-radius: 6px; overflow-x: auto; }
.msg.notice { color: var(--muted); font-style: italic; }
.msg.notice.error { color: var(--err); }
.tool, .activity { color: var(--muted); font-size: 12px; }
.plan { margin: 0; padding-left: 18px; font-size: 12px; }
#requests { display: flex; flex-direction: column; gap: 6px; padding: 0 8px; }
.card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 8px; overflow-wrap: anywhere; }
.card .buttons { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
#composer { border-top: 1px solid var(--border); padding: 8px; display: flex; flex-direction: column; gap: 6px; }
#composer textarea { width: 100%; resize: vertical; font: inherit; }
.row { display: flex; justify-content: flex-end; gap: 6px; }
button { cursor: pointer; }
button:disabled { cursor: default; }
```

- [ ] **Step 8: Creare `extension/src/sidepanel/sidepanel.ts`**

```ts
import type { CopilotState, HubToExt, PromptBlock } from "../../../shared/protocol";
import { DEFAULT_PERMISSIONS, type Mode, type PermissionState } from "../background/permissions";
import type { ConfirmChoice, PageContext, PanelToSw, SwToPanel } from "../messages";
import { renderMarkdown } from "./markdown";
import { describeUpdate, type UpdateView } from "./updates";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusEl = $("status");
const modeEl = $<HTMLSelectElement>("mode");
const cwdEl = $<HTMLInputElement>("cwd");
const allowlistEl = $("allowlist");
const bannerEl = $("banner");
const messagesEl = $("messages");
const requestsEl = $("requests");
const inputEl = $<HTMLTextAreaElement>("input");
const attachEl = $<HTMLInputElement>("attach");
const sendEl = $<HTMLButtonElement>("send");
const stopEl = $<HTMLButtonElement>("stop");

const STATUS_LABEL: Record<CopilotState, string> = { idle: "In attesa", starting: "Avvio di Copilot…", ready: "Pronto", error: "Errore", exited: "Sessione terminata" };

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 5000;
/** A connection that lived this long resets the reconnect backoff. */
const STABLE_CONNECTION_MS = 5000;

let port: chrome.runtime.Port;
let portAlive = false;
let connectedAt = 0;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let agentEl: HTMLElement | null = null;
let agentText = "";
let ready = false;
let busy = false;
let submitting = false;
let perm: PermissionState = DEFAULT_PERMISSIONS;
let pageContextResolver: ((r: { context?: PageContext; error?: string }) => void) | null = null;
const toolEls = new Map<string, HTMLElement>();
const cards = new Map<string, HTMLElement>();

const settingsReady = chrome.storage.local
  .get(["perm", "cwd"])
  .then((r) => {
    perm = (r.perm as PermissionState | undefined) ?? DEFAULT_PERMISSIONS;
    modeEl.value = perm.mode;
    cwdEl.value = (r.cwd as string | undefined) ?? "";
    renderAllowlist();
  })
  .catch(() => {});

function scrollToEnd(): void {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function add(cls: string, text = ""): HTMLElement {
  const el = document.createElement("div");
  el.className = cls;
  el.textContent = text;
  messagesEl.append(el);
  scrollToEnd();
  return el;
}

const endAgent = () => {
  agentEl = null;
  agentText = "";
};

function refreshComposer(): void {
  sendEl.disabled = !ready || busy || submitting;
  stopEl.hidden = !busy;
}

function setBusy(b: boolean): void {
  busy = b;
  refreshComposer();
}

function setStatus(text: string, cls: string): void {
  statusEl.textContent = text;
  statusEl.className = `status ${cls}`;
}

function showBanner(text: string | null): void {
  bannerEl.hidden = !text;
  bannerEl.textContent = text ?? "";
}

function clearTranscript(): void {
  messagesEl.replaceChildren();
  toolEls.clear();
  endAgent();
  setBusy(false);
}

function renderUpdate(v: UpdateView): void {
  if (!v) return;
  if (v.kind === "agent-text") {
    agentText += v.text;
    agentEl ??= add("msg agent");
    agentEl.replaceChildren(renderMarkdown(agentText));
    scrollToEnd();
    return;
  }
  endAgent();
  if (v.kind === "tool") {
    let el = toolEls.get(v.id);
    if (!el) {
      el = add("tool");
      toolEls.set(v.id, el);
      el.dataset.title = v.title ?? "Tool";
    }
    if (v.title) el.dataset.title = v.title;
    el.textContent = `⚙ ${el.dataset.title}${v.status ? ` — ${v.status}` : ""}`;
  } else if (v.kind === "plan") {
    const ul = document.createElement("ul");
    ul.className = "plan";
    for (const e of v.entries) {
      const li = document.createElement("li");
      li.textContent = `${e.status === "completed" ? "✔" : e.status === "in_progress" ? "▶" : "○"} ${e.content}`;
      ul.append(li);
    }
    add("msg").append(ul);
  } else {
    add("msg notice", v.text);
  }
}

async function startSession(): Promise<void> {
  await settingsReady;
  post({ type: "hub", msg: { type: "session.start", cwd: cwdEl.value } });
}

function onHub(msg: HubToExt): void {
  switch (msg.type) {
    case "status":
      showBanner(null);
      setStatus(STATUS_LABEL[msg.copilot] + (msg.message ? `: ${msg.message}` : ""), msg.copilot);
      ready = msg.copilot === "ready";
      // The service worker drops its history on session.start: mirror that in every open panel.
      if (msg.copilot === "starting") clearTranscript();
      if (msg.copilot === "idle") void startSession();
      if (!ready) setBusy(false);
      refreshComposer();
      break;
    case "session.update":
      renderUpdate(describeUpdate(msg.update));
      break;
    case "prompt.done":
      endAgent();
      setBusy(false);
      if (msg.stopReason !== "end_turn") add("msg notice", `Interrotto (${msg.stopReason}).`);
      break;
    case "prompt.error":
      endAgent();
      setBusy(false);
      add("msg notice error", `Errore: ${msg.message}`);
      break;
  }
}

function addCard(id: string, description: string, buttons: { label: string; onClick: () => void }[]): void {
  if (cards.has(id)) return;
  const card = document.createElement("div");
  card.className = "card";
  const p = document.createElement("div");
  p.textContent = description;
  const row = document.createElement("div");
  row.className = "buttons";
  for (const b of buttons) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = b.label;
    btn.onclick = () => {
      removeCard(id);
      b.onClick();
    };
    row.append(btn);
  }
  card.append(p, row);
  cards.set(id, card);
  requestsEl.append(card);
}

function removeCard(id: string): void {
  cards.get(id)?.remove();
  cards.delete(id);
}

function resolvePageContext(r: { context?: PageContext; error?: string }): void {
  const resolve = pageContextResolver;
  pageContextResolver = null;
  resolve?.(r);
}

function connect(): void {
  reconnectTimer = undefined;
  const p = chrome.runtime.connect({ name: "sidepanel" });
  port = p;
  portAlive = true;
  connectedAt = Date.now();
  p.onMessage.addListener(onMessage);
  p.onDisconnect.addListener(() => onDisconnect(p));
}

/** The service worker went away (idle timeout, crash, update): reset and reconnect. */
function onDisconnect(p: chrome.runtime.Port): void {
  void chrome.runtime.lastError;
  if (p !== port || !portAlive) return;
  portAlive = false;
  ready = false;
  resolvePageContext({ error: "connessione al service worker persa" });
  // The new service worker replays its own history and pending requests on connect.
  clearTranscript();
  for (const id of [...cards.keys()]) removeCard(id);
  showBanner(null);
  setStatus("Service worker disconnesso, riconnessione…", "error");
  refreshComposer();
  if (reconnectTimer) return;
  if (Date.now() - connectedAt >= STABLE_CONNECTION_MS) reconnectDelay = RECONNECT_MIN_MS;
  reconnectTimer = setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
}

function post(m: PanelToSw): boolean {
  try {
    port.postMessage(m);
    return true;
  } catch (e) {
    // The port died before its onDisconnect fired: the new service worker would not know this request.
    onDisconnect(port);
    add("msg notice error", `Messaggio non inviato (${e instanceof Error ? e.message : String(e)}): riprova dopo la riconnessione.`);
    return false;
  }
}

function onMessage(m: SwToPanel): void {
  switch (m.type) {
    case "hub":
      onHub(m.msg);
      break;
    case "hub.disconnected":
      // Pending cards are removed by the request.resolved messages the service worker sends first.
      ready = false;
      setStatus("Host non connesso", "error");
      setBusy(false);
      showBanner(
        `Host nativo non disponibile (${m.message}).\n\nInstallalo dal terminale nella cartella del progetto:\n  npm run install-host -- --extension-id ${chrome.runtime.id}\npoi ricarica l'estensione.`,
      );
      break;
    case "user.prompt":
      endAgent();
      add("msg user", m.text);
      setBusy(true);
      break;
    case "confirm": {
      const reply = (choice: ConfirmChoice) => post({ type: "confirm.reply", id: m.id, choice });
      const buttons = [{ label: "Consenti", onClick: () => reply("allow") }];
      if (m.canAlwaysAllow) buttons.push({ label: "Consenti sempre per questo sito", onClick: () => reply("always") });
      buttons.push({ label: "Nega", onClick: () => reply("deny") });
      addCard(m.id, `🌐 ${m.description}`, buttons);
      break;
    }
    case "permission":
      addCard(m.id, `🔐 ${m.title}`, [
        ...m.options.map((o) => ({ label: o.name, onClick: () => post({ type: "permission.reply", id: m.id, requestId: m.requestId, optionId: o.optionId }) })),
        { label: "Annulla", onClick: () => post({ type: "permission.reply", id: m.id, requestId: m.requestId, optionId: null }) },
      ]);
      break;
    case "request.resolved":
      removeCard(m.id);
      break;
    case "tool.activity":
      endAgent();
      add("activity", `🌐 ${m.name} — ${m.status}${m.detail ? `: ${m.detail}` : ""}`);
      break;
    case "page.context.result":
      resolvePageContext(m);
      break;
  }
}

function requestPageContext(): Promise<{ context?: PageContext; error?: string }> {
  return new Promise((resolve) => {
    pageContextResolver = resolve;
    post({ type: "page.context" });
  });
}

async function submit(): Promise<void> {
  const text = inputEl.value.trim();
  if (!text || !ready || busy || submitting) return;
  submitting = true;
  refreshComposer();
  try {
    const blocks: PromptBlock[] = [{ type: "text", text }];
    if (attachEl.checked) {
      const r = await requestPageContext();
      if (r.context) {
        blocks.push({ type: "resource", resource: { uri: r.context.url, mimeType: "text/plain", text: `# ${r.context.title}\n\n${r.context.text}` } });
      } else {
        add("msg notice error", `Impossibile allegare la pagina: ${r.error}`);
      }
    }
    // The service worker may have restarted while the page context was being read.
    if (!ready) return;
    if (post({ type: "hub", msg: { type: "prompt", blocks } })) inputEl.value = "";
  } finally {
    submitting = false;
    refreshComposer();
  }
}

function renderAllowlist(): void {
  allowlistEl.replaceChildren(
    ...perm.allowlist.map((host) => {
      const li = document.createElement("li");
      li.textContent = host;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.textContent = "Rimuovi";
      rm.onclick = () => chrome.storage.local.set({ perm: { ...perm, allowlist: perm.allowlist.filter((h) => h !== host) } });
      li.append(rm);
      return li;
    }),
  );
}

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  void submit();
});
inputEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void submit();
  }
});
stopEl.onclick = () => void post({ type: "hub", msg: { type: "cancel" } });
$("new-session").onclick = () => void startSession();
modeEl.onchange = () => chrome.storage.local.set({ perm: { ...perm, mode: modeEl.value as Mode } });
cwdEl.onchange = () => chrome.storage.local.set({ cwd: cwdEl.value });

connect();

chrome.storage.onChanged.addListener((changes) => {
  if (changes.perm?.newValue) {
    perm = changes.perm.newValue as PermissionState;
    modeEl.value = perm.mode;
    renderAllowlist();
  }
});
```

Note sul protocollo con il service worker:
- Il SW azzera la cronologia a ogni `session.start` (e ignora un `session.start` duplicato mentre è `starting`): ogni pannello svuota la trascrizione quando riceve lo stato `starting`, così tutti i pannelli aperti restano allineati.
- Le card di conferma/permesso sono rimosse solo da `request.resolved` (o dal click locale): alla disconnessione dell'host il SW risolve ogni richiesta pendente inviando `request.resolved` prima di `hub.disconnected`; `permission.cancelled` è gestito dal SW e arriva al pannello come `request.resolved`. "Nuova sessione" non svuota le card, che restano finché il SW non le risolve.
- La sessione automatica sullo stato `idle` attende la lettura di `cwd` da storage. "Invia" è attivo solo con Copilot `ready`, nessun prompt in corso e nessun allegato in preparazione.
- Se il service worker termina (idle dopo la disconnessione dell'host, crash, aggiornamento) la porta del pannello si chiude: il pannello risolve con errore l'eventuale richiesta di contesto pagina in corso (così `submitting` torna falso e il prompt non viene inviato), svuota trascrizione e card (il nuovo SW non ha cronologia e reinvia le richieste pendenti) e si riconnette con backoff 500 ms → 5 s (azzerato se la connessione è durata almeno 5 s). Il nuovo SW avvia un nuovo hub che invia `idle`, quindi la sessione automatica riparte una sola volta. `post()` su una porta morta non lancia: segnala l'errore nella trascrizione e avvia la riconnessione.

- [ ] **Step 9: Typecheck, test e build**

Run: `npx tsc --noEmit && npx vitest run && node scripts/build.mjs && ls dist/extension dist/host`
Expected: tutti i test PASS; `dist/extension` contiene `manifest.json icon.png sidepanel.html sidepanel.css sidepanel.js service-worker.js`; `dist/host` contiene `hub.js browser-mcp.js install.js`.

- [ ] **Step 10: Commit**

```bash
git add -A && git commit -m "feat(ext): side panel chat UI"
```

---

### Task 13: README, smoke test e verifica end-to-end

**Files:**
- Create: `README.md`
- Create: `scripts/smoke.mjs` (smoke test dell'host in una HOME isolata)
- Modify: `package.json` (script `smoke`), `.gitignore` (`.smoke/`)
- Modify: `docs/superpowers/specs/2026-11-26-copilot-in-browser-design.md` (deviazioni: installer con `COPILOT_HOME`, launcher che fissa `node`, snap Chromium, Flatpak non supportato; tool call come righe di stato; smoke test)

- [ ] **Step 1: Creare `README.md`**

Tutti i comandi, flag e percorsi sono verificati sul codice (`host/src/install.ts`, `install-lib.ts`, `paths.ts`, `shared/tools.ts`, `extension/src/background/permissions.ts`, `service-worker.ts`). Non esiste uno script di disinstallazione: il README documenta la rimozione manuale.

````markdown
# Copilot in Browser

Estensione Chromium (Chrome, Edge, Brave, Chromium) che porta **GitHub Copilot CLI** in un side panel e gli permette di leggere e controllare le tab del browser — anche quando usi `copilot` dal terminale.

```
Side panel + service worker ──Native Messaging──► hub (Node) ──► copilot --acp   (chat del side panel)
                                                   ▲ socket locale + token
             copilot (terminale) / copilot --acp ──► browser-mcp (server MCP "copilot-in-browser")
```

L'hub è avviato da Chrome tramite Native Messaging quando l'estensione si carica e resta attivo finché Chrome è aperto: è lui a servire i tool `browser_*` sia alla chat del side panel sia al `copilot` lanciato nel terminale.

## Requisiti

- **Node.js ≥ 20**. L'installer scrive nel launcher e nella configurazione MCP il percorso assoluto del `node` con cui lo esegui (es. quello di nvm), perché Chrome avvia l'host con un `PATH` minimale. **Se cambi versione di Node (o la rimuovi) riesegui l'installer.**
- **GitHub Copilot CLI** installato, nel `PATH` e autenticato (`copilot login`). L'installer salva il percorso di `copilot` che trova nel `PATH`.
- **Chrome / Chromium / Edge / Brave ≥ 116**, su Linux, macOS o Windows.

## Installazione

1. Compila:
   ```bash
   npm install
   npm run build        # genera dist/host e dist/extension
   ```
2. Apri `chrome://extensions` (o `edge://extensions`, `brave://extensions`), attiva **Modalità sviluppatore**, clicca **Carica estensione non pacchettizzata** e seleziona la cartella `dist/extension`.
3. Copia l'**ID** dell'estensione (32 lettere `a`–`p`, mostrato nella scheda dell'estensione). Lo trovi anche nel side panel: finché l'host non è installato, il messaggio d'errore mostra il comando esatto da lanciare.
4. Registra l'host nativo dalla cartella del progetto:
   ```bash
   npm run install-host -- --extension-id <ID>
   ```
   (`install-host` ricompila e poi esegue `dist/host/install.js`; l'unica opzione è `--extension-id`, obbligatoria.)
5. Ricarica l'estensione in `chrome://extensions` e clicca la sua icona: si apre il side panel, lo stato passa a **Pronto**.

Riesegui il passo 4 se cambi versione di Node, sposti la cartella del progetto (i percorsi in `dist/host` sono assoluti) o l'ID dell'estensione cambia (ad esempio caricandola da un'altra cartella).

### Cosa scrive l'installer

| Percorso | Contenuto |
|---|---|
| `~/.copilot-in-browser/` (permessi `0700`) | cartella dell'app |
| `~/.copilot-in-browser/token` (`0600`) | token casuale per l'IPC hub ↔ browser-mcp (creato solo se manca) |
| `~/.copilot-in-browser/config.json` | `{ "copilotPath": "…" }`, percorso di `copilot` trovato nel `PATH` |
| `~/.copilot-in-browser/hub.sh` (Windows: `hub.bat`) | launcher che fissa il `node` corrente ed esegue `dist/host/hub.js` |
| Manifest Native Messaging `com.github.copilot_in_browser.json` | vedi sotto; `allowed_origins` contiene solo `chrome-extension://<ID>/` |
| `$COPILOT_HOME/mcp-config.json` (default `~/.copilot/mcp-config.json`) | aggiunge/aggiorna il server `copilot-in-browser` (`node dist/host/browser-mcp.js`, `tools: ["*"]`) conservando gli altri server; se il file non è JSON valido l'installer si ferma senza toccare nulla |

Manifest Native Messaging, scritti **solo per i browser la cui cartella profilo esiste**:

- **Linux**: `~/.config/{google-chrome,chromium,microsoft-edge,BraveSoftware/Brave-Browser}/NativeMessagingHosts/` e, per Chromium snap, `~/snap/chromium/common/chromium/NativeMessagingHosts/` (se esiste `~/snap/chromium`).
- **macOS**: `~/Library/Application Support/{Google/Chrome,Chromium,Microsoft Edge,BraveSoftware/Brave-Browser}/NativeMessagingHosts/`.
- **Windows**: il manifest va in `%USERPROFILE%\.copilot-in-browser\` e viene registrato in `HKCU\Software\{Google\Chrome,Chromium,Microsoft\Edge,BraveSoftware\Brave-Browser}\NativeMessagingHosts\com.github.copilot_in_browser`.

Se non trova nessun browser l'installer termina con errore elencando le cartelle controllate. I browser **Flatpak** (`~/.var/app/…`) non sono supportati.

A runtime l'hub crea anche `~/.copilot-in-browser/hub.sock` (socket Unix `0600`; su Windows la named pipe `\\.\pipe\copilot-in-browser-<utente>`) e il log `~/.copilot-in-browser/hub.log`.

## Uso

### Side panel
- Chatta con Copilot (risposte in streaming in markdown, una riga di stato per ogni tool call). **Stop** interrompe la risposta, **Nuova sessione** riavvia `copilot --acp`.
- **Allega pagina corrente** aggiunge URL, titolo e testo della tab attiva al prompt.
- **Impostazioni**: cartella di lavoro della sessione (default: home utente) e siti consentiti in modalità Automatico (rimovibili).
- Le richieste di permesso di Copilot stesso (comandi shell, scrittura file…) compaiono come card con le opzioni proposte da Copilot.
- Riaprendo il side panel si rivede la cronologia della sessione corrente finché il service worker resta attivo.

### Permessi (selettore in alto, salvato in `chrome.storage.local`)
- **Sola lettura**: Copilot può solo leggere tab, pagine e screenshot; le azioni vengono rifiutate.
- **Chiedi** (default): ogni azione (click, digitazione, navigazione, tasti, scroll, apertura/chiusura tab) mostra una card **Consenti / Nega**. Senza risposta entro 60 s l'azione è negata.
- **Automatico**: azioni senza conferma sui siti in allowlist (sottodomini inclusi); altrove la card offre anche **Consenti sempre per questo sito**, che aggiunge il dominio.
- Sempre bloccate, in ogni modalità: pagine `chrome://`, `chrome-extension://`, `chrome-untrusted://`, `edge://`, `brave://`, `devtools://`, `view-source:` e il Chrome Web Store ("Pagina protetta"). `browser_navigate`/`browser_tab_new` accettano solo URL `http(s)` (più `about:blank`).
- Se la tab cambia dominio tra la conferma e l'esecuzione, l'azione viene annullata.

### I 13 tool (server MCP `copilot-in-browser`)

| Tool | Tipo | Cosa fa |
|---|---|---|
| `browser_tabs_list` | lettura | elenca le tab (id, titolo, URL); `*` marca la tab bersaglio |
| `browser_tab_select` | lettura | porta in primo piano una tab e la rende bersaglio |
| `browser_get_page_text` | lettura | titolo, URL e testo visibile (max 20 000 caratteri) |
| `browser_read_page` | lettura | albero di accessibilità semplificato con ref `[e12]` per gli elementi interattivi (password mascherate) |
| `browser_find` | lettura | cerca elementi per testo visibile o selettore CSS, restituisce i ref |
| `browser_screenshot` | lettura | JPEG dell'area visibile (senza overlay) |
| `browser_navigate` | azione | va a un URL, oppure `back` / `forward` |
| `browser_click` | azione | click su un ref |
| `browser_type` | azione | imposta il valore di input/textarea/contenteditable o sceglie un'opzione di `<select>` |
| `browser_press_key` | azione | preme un tasto (Enter, Tab, Escape, Backspace, frecce, PageUp/Down, Home, End) come input "trusted" |
| `browser_scroll` | azione | scorre su/giù o porta in vista un ref |
| `browser_tab_new` | azione | apre una tab con un URL e la rende bersaglio |
| `browser_tab_close` | azione | chiude una tab per id |

Mentre Copilot agisce su una pagina compaiono un bordo viola, la pill "Copilot sta lavorando qui" e un cursore animato con l'etichetta dell'azione; l'overlay sparisce a fine risposta o dopo 15 s di inattività.

`browser_press_key` usa `chrome.debugger`: per un istante Chrome mostra la barra gialla "… ha avviato il debug di questo browser". È normale; la sessione di debug viene chiusa subito dopo il tasto.

### Dal terminale
Con il browser aperto e l'estensione attiva, `copilot` vede i tool `browser_*` tramite `~/.copilot/mcp-config.json`:

```bash
copilot                                    # interattivo: "leggi la pagina aperta nel browser e riassumila"
copilot -p "Usa browser_tabs_list e dimmi i titoli delle tab aperte" --allow-tool copilot-in-browser
```

Le conferme delle azioni seguono la modalità scelta nel side panel. Se il side panel è chiuso compaiono un badge sull'icona e una notifica di sistema; la card è visibile quando apri il panel. Se il browser non è aperto i tool rispondono "Browser non connesso: apri Chrome con l'estensione Copilot in Browser attiva."

## Sviluppo

```bash
npm test             # unit test (Vitest)
npm run typecheck    # tsc --noEmit
npm run build        # dist/host + dist/extension
npm run smoke        # build + smoke test dell'host (vedi sotto)
```

### Smoke test dell'host
`npm run smoke` (Linux/macOS) **non tocca il tuo profilo**: esegue l'installer con `HOME` e `COPILOT_HOME` puntati a `.smoke/home` (ignorata da git) e verifica manifest, launcher, token, merge di `mcp-config.json`; poi controlla che `browser-mcp` esponga 13 tool e risponda "Browser non connesso" senza hub; infine avvia l'hub tramite il launcher (come fa Chrome) con una finta estensione sul canale Native Messaging e verifica che una chiamata MCP arrivi all'estensione e torni indietro.

```bash
npm run build && node scripts/smoke.mjs --prompt
```
aggiunge un prompt reale a `copilot --acp` (serve `copilot login`; per l'autenticazione usa il tuo `COPILOT_HOME`, senza modificarne `mcp-config.json`). Atteso: `status starting`, `status ready`, righe `session.update … agent_message_chunk`, `prompt.done end_turn`.

### Verifica end-to-end manuale
1. `npm run install-host -- --extension-id <ID>`, ricaricare l'estensione, aprire il side panel: stato **Pronto**.
2. Servire la fixture: `python3 -m http.server 8765 -d test/fixtures` (o `npx --yes http-server test/fixtures -p 8765`) e aprire `http://localhost:8765/form.html`.
3. Modalità **Chiedi**: "Compila il campo Nome con 'Ivan' e invia il form". Attese: card di conferma per `browser_type` e `browser_click`; dopo **Consenti** la pagina mostra "Inviato: Ivan". Nel frattempo: bordo viola + pill "Copilot sta lavorando qui", cursore viola sul campo Nome ("Digitazione") e poi su "Invia" ("Clic", con onda); a risposta conclusa l'overlay sparisce.
4. Modalità **Sola lettura**: stessa richiesta → Copilot riferisce che l'azione è disattivata; la pagina non cambia.
5. Modalità **Automatico**: alla prima azione scegliere **Consenti sempre per questo sito** → `localhost` compare in Impostazioni; la richiesta successiva non chiede conferma.
6. **Allega pagina corrente** + "Di cosa parla questa pagina?" → risposta basata sulla fixture.
7. "Premi Tab nella pagina" → barra gialla di debug per un istante, il focus si sposta.
8. Aprire `chrome://settings` e chiedere di leggerla → errore "Pagina protetta".
9. `browser_screenshot` ("fai uno screenshot della pagina") → l'immagine non contiene l'overlay.
10. Terminale: `copilot -p "Usa browser_tabs_list e dimmi i titoli delle tab aperte" --allow-tool copilot-in-browser` → elenco corretto.
11. Chiudere il side panel, dal terminale chiedere un click in modalità Chiedi → badge + notifica; riaprendo il panel la card è presente.

## Risoluzione problemi

- **"Host nativo non disponibile (Specified native messaging host not found)"**: installer non eseguito, ID sbagliato o browser non rilevato (controlla l'output dell'installer: elenca le cartelle in cui ha scritto il manifest). Riesegui `npm run install-host -- --extension-id <ID>` e ricarica l'estensione.
- **"Native host has exited" / l'hub muore subito**: di solito il `node` fissato nel launcher non esiste più (versione nvm rimossa) o `dist/` è stata cancellata/spostata. Riesegui l'installer. Dettagli in `~/.copilot-in-browser/hub.log`.
- **"Copilot CLI non trovato"**: `copilot` è stato spostato o reinstallato altrove; riesegui l'installer (salva il percorso in `config.json`).
- **"Copilot non autenticato"**: `copilot login` nel terminale, poi **Nuova sessione**.
- **"Browser non connesso" dal terminale**: il browser non è aperto, l'estensione è disattivata o l'host non parte (vedi sopra). Con più profili/browser attivi serve il terminale solo l'ultimo hub avviato (il più recente prende il socket).
- **"Token mancante"**: `~/.copilot-in-browser/token` assente; riesegui l'installer.
- **"…mcp-config.json non è JSON valido"**: correggi o rimuovi il file e riesegui l'installer.
- **Chromium snap**: il manifest viene scritto, ma il confinamento snap potrebbe impedire l'avvio del launcher in `~/.copilot-in-browser`; se l'hub non parte usa Chrome/Chromium non-snap.
- **Pagina "Pagina protetta"**: comportamento voluto per le pagine interne del browser e il Web Store.

## Disinstallazione

Non c'è uno script di disinstallazione. A mano:
1. Rimuovi l'estensione da `chrome://extensions`.
2. Elimina i file `com.github.copilot_in_browser.json` nelle cartelle `NativeMessagingHosts` elencate sopra (Windows: `reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.github.copilot_in_browser" /f`, e analoghe per Chromium, Edge, Brave).
3. Elimina `~/.copilot-in-browser/`.
4. Rimuovi la voce `copilot-in-browser` da `mcpServers` in `~/.copilot/mcp-config.json` (o `$COPILOT_HOME/mcp-config.json`).

## Note di sicurezza

- Solo l'estensione con l'ID indicato (`allowed_origins`) può avviare l'host nativo.
- Il socket/pipe dell'hub accetta comandi solo da client che presentano il token di `~/.copilot-in-browser/token` (cartella `0700`, file e socket `0600`); connessioni non autenticate vengono chiuse dopo 5 s. Qualunque processo del tuo utente che legga il token può però controllare il browser: è lo stesso perimetro di fiducia di Copilot CLI.
- La sessione del side panel avvia `copilot --acp --allow-tool copilot-in-browser`: Copilot non chiede conferme proprie per i tool del browser perché il controllo è fatto dall'estensione (modalità + allowlist + pagine protette). Gli altri permessi di Copilot (shell, file) restano soggetti alle sue conferme, mostrate nel side panel.
- L'estensione ha `host_permissions: <all_urls>` e il permesso `debugger`: i contenuti delle pagine aperte possono finire nel contesto del modello. Usa **Sola lettura** o **Chiedi** su siti sensibili e ricorda che il testo di una pagina può contenere istruzioni malevole (prompt injection): rileggi le card di conferma prima di consentire.
- I campi password sono mascherati in `browser_read_page`, ma `browser_get_page_text` e gli screenshot mostrano ciò che è visibile nella pagina.
````

- [ ] **Step 2: Smoke test dell'host (`scripts/smoke.mjs`)**

Non tocca il profilo reale: installer con `HOME`/`COPILOT_HOME` = `.smoke/home` (gitignored), non supportato su Windows (scriverebbe nel registro HKCU reale).

```js
// Host-side smoke test, isolated from the real profile: runs the installer with HOME and
// COPILOT_HOME pointing to .smoke/home, then exercises browser-mcp and the hub (through the
// generated launcher, as Chrome would) with a fake extension on the Native Messaging pipe.
// Usage: npm run build && node scripts/smoke.mjs [--prompt]
//   --prompt  also sends a real prompt to `copilot --acp` (requires `copilot login`; uses your real ~/.copilot for auth)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const home = path.join(root, ".smoke", "home");
const withPrompt = process.argv.includes("--prompt");
const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
const HOST_NAME = "com.github.copilot_in_browser";

if (process.platform === "win32") {
  console.error("smoke.mjs: on Windows the installer writes to the real HKCU registry; not supported.");
  process.exit(1);
}
if (!fs.existsSync(path.join(root, "dist", "host", "install.js"))) {
  console.error("smoke.mjs: run `npm run build` first.");
  process.exit(1);
}

let failures = 0;
const check = (ok, label, detail = "") => {
  console.log(`${ok ? "✔" : "✖"} ${label}${!ok && detail ? `\n    ${detail}` : ""}`);
  if (!ok) failures++;
};

fs.rmSync(path.join(root, ".smoke"), { recursive: true, force: true });
const browserRoot =
  process.platform === "darwin" ? path.join(home, "Library", "Application Support", "Google", "Chrome") : path.join(home, ".config", "google-chrome");
fs.mkdirSync(browserRoot, { recursive: true });
if (process.platform === "linux") fs.mkdirSync(path.join(home, "snap", "chromium"), { recursive: true });
const copilotHome = path.join(home, ".copilot");
fs.mkdirSync(copilotHome, { recursive: true });
fs.writeFileSync(path.join(copilotHome, "mcp-config.json"), JSON.stringify({ mcpServers: { other: { type: "local", command: "x", args: [] } } }));

const env = { ...process.env, HOME: home, COPILOT_HOME: copilotHome };

// 1. Installer
try {
  execFileSync(process.execPath, [path.join(root, "dist", "host", "install.js"), "--extension-id", EXT_ID], { env, stdio: "pipe" });
  check(true, "installer exits 0");
} catch (e) {
  check(false, "installer exits 0", String(e.stderr ?? e));
  process.exit(1);
}
const appDir = path.join(home, ".copilot-in-browser");
const launcher = path.join(appDir, "hub.sh");
const manifestFiles = [path.join(browserRoot, "NativeMessagingHosts", `${HOST_NAME}.json`)];
if (process.platform === "linux") manifestFiles.push(path.join(home, "snap", "chromium", "common", "chromium", "NativeMessagingHosts", `${HOST_NAME}.json`));
for (const f of manifestFiles) {
  const m = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
  check(m.path === launcher && m.allowed_origins?.[0] === `chrome-extension://${EXT_ID}/`, `native manifest ${path.relative(home, f)}`);
}
check(!fs.existsSync(path.join(home, ".config", "chromium", "NativeMessagingHosts")), "no manifest for browsers that are not installed");
check((fs.statSync(path.join(appDir, "token")).mode & 0o777) === 0o600, "token has mode 0600");
check(fs.readFileSync(launcher, "utf8").includes(process.execPath), "launcher pins the node path");
check(!!JSON.parse(fs.readFileSync(path.join(appDir, "config.json"), "utf8")).copilotPath, "config.json has copilotPath");
const mcp = JSON.parse(fs.readFileSync(path.join(copilotHome, "mcp-config.json"), "utf8"));
check(!!mcp.mcpServers.other && mcp.mcpServers["copilot-in-browser"]?.args?.[0]?.endsWith("browser-mcp.js"), "mcp-config.json merged, existing servers kept");

// Minimal MCP stdio client for browser-mcp.
function mcpClient() {
  const p = spawn(process.execPath, [path.join(root, "dist", "host", "browser-mcp.js")], { env, stdio: ["pipe", "pipe", "inherit"] });
  const waiters = new Map();
  let buf = "";
  let nextId = 1;
  p.stdout.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiters.get(msg.id)?.(msg);
    }
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiters.set(id, resolve);
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  return {
    async init() {
      await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    },
    request,
    callTool: async (name, args = {}) => (await request("tools/call", { name, arguments: args })).result,
    close: () => p.kill(),
  };
}

const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout: ${label}`)), ms))]);

// 2. browser-mcp without a hub
{
  const c = mcpClient();
  await c.init();
  const tools = (await c.request("tools/list", {})).result.tools.map((t) => t.name);
  check(tools.length === 13 && tools.every((t) => t.startsWith("browser_")), `browser-mcp lists 13 browser_* tools (${tools.length})`);
  const r = await c.callTool("browser_tabs_list");
  check(r.isError && /Browser non connesso/.test(r.content[0].text), "without hub: \"Browser non connesso\"", JSON.stringify(r));
  c.close();
}

// 3. Hub via launcher with a fake extension, then browser-mcp → hub → extension round trip
const enc = (m) => {
  const b = Buffer.from(JSON.stringify(m));
  const h = Buffer.alloc(4);
  h.writeUInt32LE(b.length);
  return Buffer.concat([h, b]);
};
const hub = spawn(launcher, [`chrome-extension://${EXT_ID}/`], { env, stdio: ["pipe", "pipe", "inherit"] });
const hubListeners = new Set();
let hbuf = Buffer.alloc(0);
hub.stdout.on("data", (c) => {
  hbuf = Buffer.concat([hbuf, c]);
  while (hbuf.length >= 4) {
    const n = hbuf.readUInt32LE(0);
    if (hbuf.length < 4 + n) break;
    const msg = JSON.parse(hbuf.subarray(4, 4 + n).toString());
    hbuf = hbuf.subarray(4 + n);
    for (const l of hubListeners) l(msg);
  }
});
const nextHubMsg = (pred, ms, label) =>
  withTimeout(
    new Promise((resolve) => {
      const l = (m) => {
        if (pred(m)) {
          hubListeners.delete(l);
          resolve(m);
        }
      };
      hubListeners.add(l);
    }),
    ms,
    label,
  );
hubListeners.add((m) => {
  if (m.type === "tool.call") hub.stdin.write(enc({ type: "tool.result", callId: m.callId, result: { ok: true, content: [{ type: "text", text: `fake:${m.name}` }] } }));
});

try {
  const idle = await nextHubMsg((m) => m.type === "status", 10_000, "hub status idle");
  check(idle.copilot === "idle", "hub starts via launcher and reports status idle");
  const sock = path.join(appDir, "hub.sock");
  await withTimeout((async () => { while (!fs.existsSync(sock)) await new Promise((r) => setTimeout(r, 50)); })(), 5000, "socket");
  check((fs.statSync(sock).mode & 0o777) === 0o600, "hub socket has mode 0600");

  const c = mcpClient();
  await c.init();
  const r = await c.callTool("browser_tabs_list");
  check(!r.isError && r.content[0].text === "fake:browser_tabs_list", "terminal MCP call reaches the extension through the hub", JSON.stringify(r));
  c.close();

  if (withPrompt) {
    // Real copilot: authenticate with the user's own Copilot home (read-only use, no install).
    hub.kill();
    await new Promise((r) => hub.once("exit", r));
    const realEnv = { ...env, COPILOT_HOME: process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot") };
    const h2 = spawn(launcher, [], { env: realEnv, stdio: ["pipe", "pipe", "inherit"] });
    let b2 = Buffer.alloc(0);
    const seen = [];
    const done = new Promise((resolve) => {
      h2.stdout.on("data", (c) => {
        b2 = Buffer.concat([b2, c]);
        while (b2.length >= 4) {
          const n = b2.readUInt32LE(0);
          if (b2.length < 4 + n) break;
          const m = JSON.parse(b2.subarray(4, 4 + n).toString());
          b2 = b2.subarray(4 + n);
          const line = `${m.type} ${m.copilot ?? m.stopReason ?? m.update?.sessionUpdate ?? m.message ?? ""}`.trim();
          if (seen.at(-1) !== line) console.log(`    ${line}`);
          seen.push(line);
          if (m.copilot === "ready") h2.stdin.write(enc({ type: "prompt", blocks: [{ type: "text", text: "Rispondi solo: ok" }] }));
          if (m.type === "prompt.done" || m.type === "prompt.error" || m.copilot === "error" || m.copilot === "exited") resolve(m);
        }
      });
    });
    h2.stdin.write(enc({ type: "session.start", cwd: home }));
    const end = await withTimeout(done, 120_000, "copilot prompt");
    check(end.type === "prompt.done" && seen.some((l) => l.includes("agent_message_chunk")), "real copilot answers a prompt", JSON.stringify(end));
    h2.stdin.end();
    await new Promise((r) => h2.once("exit", r));
  }
} catch (e) {
  check(false, "hub round trip", String(e));
} finally {
  hub.kill();
}

console.log(failures ? `\n${failures} check falliti (log: ${path.join(appDir, "hub.log")})` : "\nSmoke test OK");
process.exit(failures ? 1 : 0);
```

In `package.json`: `"smoke": "node scripts/build.mjs && node scripts/smoke.mjs"`; in `.gitignore`: `.smoke/`.

Run: `npm run smoke`
Expected: 13 righe `✔` (installer, 2 manifest Linux incluso snap, nessun manifest per browser assenti, token 0600, launcher con `node` fissato, `config.json`, merge `mcp-config.json`, 13 tool, "Browser non connesso", hub via launcher → `status idle`, socket 0600, round trip MCP → hub → estensione finta) e `Smoke test OK`.

Run (richiede `copilot login`): `node scripts/smoke.mjs --prompt`
Expected in più: `status starting`, `status ready`, `session.update … agent_message_chunk`, `prompt.done end_turn`, `✔ real copilot answers a prompt`.

- [ ] **Step 3: Verifiche automatiche**

Run: `npx tsc --noEmit && npx vitest run && npm run build && npm run smoke`
Expected: nessun errore TypeScript, tutti i test passano, build e smoke OK.

- [ ] **Step 4: Verifica end-to-end manuale in Chrome**

Seguire la checklist "Verifica end-to-end manuale" del README (11 punti: stato Pronto, fixture servita con `python3 -m http.server 8765 -d test/fixtures`, modalità Chiedi con overlay/cursore, Sola lettura, Automatico + allowlist, Allega pagina corrente, `browser_press_key` con barra di debug, `chrome://settings` → "Pagina protetta", screenshot senza overlay, `copilot -p … --allow-tool copilot-in-browser` dal terminale, badge + notifica a side panel chiuso).

- [ ] **Step 5: Aggiornare lo spec con le deviazioni, poi commit**

```bash
git add -A && git commit -m "docs: README, host smoke test and end-to-end verification guide"
```
