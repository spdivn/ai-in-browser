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
const HOST_NAME = "dev.spdivn.ai_pilot";

if (process.platform === "win32") {
  console.error("smoke.mjs: on Windows the installer writes to the real HKCU registry; not supported.");
  process.exit(1);
}
if (!fs.existsSync(path.join(root, "dist", "host", "install.js"))) {
  console.error("smoke.mjs: run `npm run build` first.");
  process.exit(1);
}

let failures = 0;
/** Prints the outcome of one check and counts failures. */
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

// English messages whatever the developer's locale: the checks below match the host's texts.
const env = { ...process.env, HOME: home, COPILOT_HOME: copilotHome, LANG: "en_US.UTF-8" };
for (const name of ["LC_ALL", "LC_MESSAGES", "LANGUAGE", "CIB_LANG"]) delete env[name];
// A host registered under the name older versions used: the installer must remove it.
const legacyManifest = path.join(browserRoot, "NativeMessagingHosts", "com.github.copilot_in_browser.json");
fs.mkdirSync(path.dirname(legacyManifest), { recursive: true });
fs.writeFileSync(legacyManifest, "{}");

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
check(!fs.existsSync(legacyManifest), "legacy host manifest removed");
check((fs.statSync(path.join(appDir, "token")).mode & 0o777) === 0o600, "token has mode 0600");
check(fs.readFileSync(launcher, "utf8").includes(process.execPath), "launcher pins the node path");
check(!!JSON.parse(fs.readFileSync(path.join(appDir, "config.json"), "utf8")).copilotPath, "config.json has copilotPath");
const mcp = JSON.parse(fs.readFileSync(path.join(copilotHome, "mcp-config.json"), "utf8"));
check(!!mcp.mcpServers.other && mcp.mcpServers["copilot-in-browser"]?.args?.[0]?.endsWith("browser-mcp.js"), "mcp-config.json merged, existing servers kept");

// 1b. Doctor: everything installed, hub not running yet (a warning, not a failure).
try {
  const out = execFileSync(process.execPath, [path.join(root, "dist", "host", "doctor.js"), "--extension-id", EXT_ID], { env, encoding: "utf8" });
  check(!out.includes("✖") && out.includes("Hub not running"), "doctor reports a healthy install", out);
} catch (e) {
  check(false, "doctor reports a healthy install", String(e.stdout ?? e));
}

// Minimal MCP stdio client for browser-mcp.
function mcpClient(extraEnv = {}) {
  const p = spawn(process.execPath, [path.join(root, "dist", "host", "browser-mcp.js")], { env: { ...env, ...extraEnv }, stdio: ["pipe", "pipe", "inherit"] });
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
  /** Sends a JSON-RPC request to the MCP server and resolves with its response. */
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiters.set(id, resolve);
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  return {
    /** Performs the MCP handshake. */
    async init() {
      await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    },
    request,
    callTool: async (name, args = {}) => (await request("tools/call", { name, arguments: args })).result,
    close: () => p.kill(),
  };
}

/** Fails when a promise does not settle in time. */
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout: ${label}`)), ms))]);

// 2. browser-mcp without a hub
{
  const c = mcpClient();
  await c.init();
  const tools = (await c.request("tools/list", {})).result.tools.map((t) => t.name);
  check(tools.length === 38 && tools.every((t) => t.startsWith("browser_")), `browser-mcp lists 38 browser_* tools (${tools.length})`);
  const r = await c.callTool("browser_tabs_list");
  check(r.isError && /Browser not connected/.test(r.content[0].text), 'without hub: "Browser not connected"', JSON.stringify(r));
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
/** Resolves with the next hub message that matches. */
const nextHubMsg = (pred, ms, label) =>
  withTimeout(
    new Promise((resolve) => {
      /** Takes the first matching message and stops listening. */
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
  if (m.type === "tool.call")
    hub.stdin.write(enc({ type: "tool.result", callId: m.callId, result: { ok: true, content: [{ type: "text", text: `fake:${m.name}` }] } }));
});

try {
  const idle = await nextHubMsg((m) => m.type === "status", 10_000, "hub status idle");
  check(idle.copilot === "idle", "hub starts via launcher and reports status idle");
  const sock = path.join(appDir, "hub.sock");
  await withTimeout(
    (async () => {
      while (!fs.existsSync(sock)) await new Promise((r) => setTimeout(r, 50));
    })(),
    5000,
    "socket",
  );
  check((fs.statSync(sock).mode & 0o777) === 0o600, "hub socket has mode 0600");

  const c = mcpClient();
  await c.init();
  const r = await c.callTool("browser_tabs_list");
  check(!r.isError && r.content[0].text === "fake:browser_tabs_list", "terminal MCP call reaches the extension through the hub", JSON.stringify(r));
  c.close();

  // Another browser's hub takes over hub.sock: the panel's copilot still reaches this hub through its private socket.
  const own = path.join(appDir, `hub-${hub.pid}.sock`);
  check(
    fs.existsSync(own),
    "hub listens on its private socket too",
    fs.readdirSync(appDir).join(" ") + "\n" + fs.readFileSync(path.join(appDir, "hub.log"), "utf8"),
  );
  fs.renameSync(sock, `${sock}.away`);
  const panel = mcpClient({ CIB_PANEL: "1", CIB_SOCKET: own });
  await panel.init();
  const pr = await panel.callTool("browser_tabs_list");
  check(!pr.isError && pr.content[0].text === "fake:browser_tabs_list", "panel MCP call reaches its own hub without hub.sock", JSON.stringify(pr));
  panel.close();
  fs.renameSync(`${sock}.away`, sock);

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
          if (m.copilot === "ready") h2.stdin.write(enc({ type: "prompt", blocks: [{ type: "text", text: "Reply only: ok" }] }));
          if (m.type === "prompt.done" || m.type === "prompt.error" || m.copilot === "error" || m.copilot === "exited") resolve(m);
        }
      });
    });
    h2.stdin.write(enc({ type: "session.start" }));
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

// Uninstaller: undoes everything the installer wrote, keeping the other MCP servers.
try {
  execFileSync(process.execPath, [path.join(root, "dist", "host", "uninstall.js")], { env, stdio: "pipe" });
  const left = JSON.parse(fs.readFileSync(path.join(copilotHome, "mcp-config.json"), "utf8")).mcpServers;
  check(!fs.existsSync(appDir) && manifestFiles.every((f) => !fs.existsSync(f)), "uninstaller removes app folder and manifests");
  check(!!left.other && !left["copilot-in-browser"], "uninstaller removes only our MCP server");
} catch (e) {
  check(false, "uninstaller exits 0", String(e.stderr ?? e));
}

console.log(failures ? `\n${failures} checks failed (log: ${path.join(appDir, "hub.log")})` : "\nSmoke test OK");
process.exit(failures ? 1 : 0);
