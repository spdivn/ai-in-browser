import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DoctorEnv, type HubProbe, parseLauncher, probeHub, recentErrors, runChecks } from "../host/src/doctor-lib";
import { launcherScript, nativeManifest } from "../host/src/install-lib";
import { encodeLine } from "../host/src/ndjson";
import { setHostLang } from "../host/src/i18n";

setHostLang("en");

const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
const HOST = "dev.spdivn.ai_pilot";

describe("doctor", () => {
  let tmp: string;
  let home: string;
  let dist: string;
  let hub: HubProbe;
  const app = () => path.join(home, ".copilot-in-browser");
  const manifestFile = () => path.join(home, ".config", "google-chrome", "NativeMessagingHosts", `${HOST}.json`);

  /** A home as the installer leaves it, for Linux with Chrome only. */
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-"));
    home = path.join(tmp, "home");
    dist = path.join(tmp, "dist", "host");
    fs.mkdirSync(dist, { recursive: true });
    for (const f of ["hub.js", "browser-mcp.js"]) fs.writeFileSync(path.join(dist, f), "");
    fs.mkdirSync(app(), { recursive: true });
    const copilot = path.join(tmp, "copilot");
    fs.writeFileSync(copilot, "");
    fs.writeFileSync(path.join(app(), "config.json"), JSON.stringify({ copilotPath: copilot }));
    fs.writeFileSync(path.join(app(), "token"), "secret", { mode: 0o600 });
    const launcher = launcherScript("linux", process.execPath, path.join(dist, "hub.js"));
    fs.writeFileSync(path.join(app(), launcher.fileName), launcher.content);
    fs.mkdirSync(path.dirname(manifestFile()), { recursive: true });
    fs.writeFileSync(manifestFile(), JSON.stringify(nativeManifest(path.join(app(), launcher.fileName), [EXT_ID])));
    fs.mkdirSync(path.join(home, ".copilot"));
    fs.writeFileSync(
      path.join(home, ".copilot", "mcp-config.json"),
      JSON.stringify({ mcpServers: { "copilot-in-browser": { command: process.execPath, args: [path.join(dist, "browser-mcp.js")] } } }),
    );
    hub = "running";
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const run = (over: Partial<DoctorEnv> = {}) =>
    runChecks({
      home,
      copilotHome: path.join(home, ".copilot"),
      platform: "linux",
      user: "me",
      distDir: dist,
      nodeVersion: "v22.1.0",
      extensionIds: [EXT_ID],
      exec: async () => ({ ok: true, out: "copilot 1.2.3\n" }),
      probeHub: async () => hub,
      ...over,
    });
  const levels = async (over?: Partial<DoctorEnv>) => (await run(over)).map((c) => c.level);
  const failing = async (over?: Partial<DoctorEnv>) => (await run(over)).filter((c) => c.level === "fail").map((c) => c.text);

  it("passes a healthy install", async () => {
    const checks = await run();
    expect(checks.every((c) => c.level === "ok")).toBe(true);
    expect(checks.map((c) => c.text).join("\n")).toContain("copilot 1.2.3");
  });

  it("only warns when the hub is not running", async () => {
    hub = "down";
    expect(await levels()).toContain("warn");
    expect(await failing()).toEqual([]);
  });

  it("fails when no browser has a valid manifest", async () => {
    fs.rmSync(manifestFile());
    expect((await failing()).join()).toContain("No browser");
  });

  it("fails on a manifest for another extension ID", async () => {
    const other = { extensionIds: [EXT_ID, "pppppppppppppppppppppppppppppppp"] };
    expect((await run(other)).some((c) => c.text.includes("allowed_origins does not contain the ID pppp"))).toBe(true);
    expect((await failing(other)).join()).toContain("No browser");
  });

  it("fails when copilot is missing or does not answer", async () => {
    expect((await failing({ exec: async () => ({ ok: false, out: "" }) })).join()).toContain("--version");
    fs.writeFileSync(path.join(app(), "config.json"), JSON.stringify({ copilotPath: path.join(tmp, "nope") }));
    expect((await failing()).join()).toContain("Copilot CLI not found");
  });

  it("warns when the host is registered from another folder, fails when the folder is gone", async () => {
    const other = path.join(tmp, "other");
    fs.mkdirSync(other);
    expect((await run({ distDir: other })).find((c) => c.level === "warn")?.text).toContain("another folder");
    fs.rmSync(path.join(dist, "hub.js"));
    expect((await failing()).join()).toContain("hub.js");
  });

  it("accepts a host copied into the app folder (npx install) when run from elsewhere", async () => {
    const copied = path.join(app(), "host");
    fs.mkdirSync(copied);
    fs.writeFileSync(path.join(copied, "hub.js"), "");
    const launcher = launcherScript("linux", process.execPath, path.join(copied, "hub.js"));
    fs.writeFileSync(path.join(app(), launcher.fileName), launcher.content);
    expect((await run({ distDir: path.join(tmp, "npx-cache") })).every((c) => c.level === "ok")).toBe(true);
  });

  it("warns about a readable token and recent hub errors", async () => {
    fs.chmodSync(path.join(app(), "token"), 0o644);
    fs.writeFileSync(path.join(app(), "hub.log"), "[t] hub started pid=1\n[t] fatal Error: boom\n[t] ipc error EADDRINUSE\n");
    const warns = (await run()).filter((c) => c.level === "warn").map((c) => c.text);
    expect(warns.join()).toContain("chmod 600");
    expect(warns.join()).toContain("fatal Error: boom");
  });

  it("stops early when the host is not installed", async () => {
    fs.rmSync(app(), { recursive: true });
    expect(await levels()).toEqual(["ok", "fail"]);
  });

  it("rejects Node older than 20", async () => {
    expect((await failing({ nodeVersion: "v18.19.0" })).join()).toContain("Node 20");
  });
});

describe("parseLauncher", () => {
  it("reads back what launcherScript writes, quotes included", () => {
    for (const platform of ["linux", "win32"] as const) {
      const node = platform === "win32" ? "C:\\n%o\\node.exe" : "/o'k/node";
      const script = platform === "win32" ? "C:\\d\\hub.js" : "/d i r/hub.js";
      expect(parseLauncher(platform, launcherScript(platform, node, script).content)).toEqual({ node, script });
    }
    expect(parseLauncher("linux", "#!/bin/sh\necho hi\n")).toBeUndefined();
  });
});

describe("recentErrors", () => {
  it("keeps the last three error lines", () => {
    const log = ["[a] fatal x", "[b] config error y", "[c] hub started", "[d] ipc error z", "[e] handle error w"].join("\n");
    expect(recentErrors(log)).toEqual(["[b] config error y", "[d] ipc error z", "[e] handle error w"]);
  });
});

describe("probeHub", () => {
  it("tells a running hub, a wrong token and no hub apart", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-"));
    const sock = path.join(dir, "hub.sock");
    const server = net.createServer((c) =>
      c.once("data", (d) =>
        c.write(encodeLine(JSON.parse(String(d)).token === "good" ? { type: "auth.ok" } : { type: "auth.error", message: "token errato" })),
      ),
    );
    await new Promise<void>((r) => server.listen(sock, r));
    try {
      expect(await probeHub(sock, "good")).toBe("running");
      expect(await probeHub(sock, "bad")).toEqual({ authError: "token errato" });
    } finally {
      await new Promise((r) => server.close(r));
    }
    expect(await probeHub(sock, "good")).toBe("down");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
