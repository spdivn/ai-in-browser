import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEV_EXTENSION_ID } from "../shared/constants";
import { setHostLang } from "../host/src/i18n";
import {
  WINDOWS_REGISTRY_KEYS,
  copyHostFiles,
  extensionIdFromKey,
  extensionIds,
  isValidExtensionId,
  launcherScript,
  manifestDirs,
  mergeMcpConfig,
  mergePath,
  nativeManifest,
  removeMcpServer,
  userPath,
  pickWindowsExecutable,
} from "../host/src/install-lib";

setHostLang("en");

const entry = { command: "/n/node", args: ["/d/browser-mcp.js"] };

describe("install-lib", () => {
  it("drops npm-injected entries from the saved user PATH", () => {
    expect(userPath("/p/node_modules/.bin:/x/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin:/home/u/.local/bin:/usr/bin", ":")).toBe(
      "/home/u/.local/bin:/usr/bin",
    );
  });

  it("merges PATH lists in order, dropping empty and duplicate entries", () => {
    expect(mergePath(":", ["/node/bin", "/home/u/.local/bin:/usr/bin:", undefined, "/usr/bin:/snap/bin"])).toBe(
      "/node/bin:/home/u/.local/bin:/usr/bin:/snap/bin",
    );
    expect(mergePath(";", ["C:\\a;C:\\b", "C:\\a"])).toBe("C:\\a;C:\\b");
  });

  it("derives the fixed extension ID from the manifest key", () => {
    const { key } = JSON.parse(fs.readFileSync("extension/static/manifest.json", "utf8"));
    expect(extensionIdFromKey(key)).toBe(DEV_EXTENSION_ID);
    expect(isValidExtensionId(extensionIdFromKey(key))).toBe(true);
  });

  it("builds the native messaging manifest", () => {
    expect(nativeManifest("/x/hub.sh", ["abcdefghijklmnopabcdefghijklmnop", DEV_EXTENSION_ID])).toEqual({
      name: "dev.spdivn.ai_pilot",
      description: "AI Pilot native host (for GitHub Copilot CLI)",
      path: "/x/hub.sh",
      type: "stdio",
      allowed_origins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop/", `chrome-extension://${DEV_EXTENSION_ID}/`],
    });
  });

  it("accepts the given IDs first, then the known ones, and refuses a malformed one", () => {
    const a = "abcdefghijklmnopabcdefghijklmnop";
    const b = "pppppppppppppppppppppppppppppppp";
    expect(extensionIds([])).toEqual([DEV_EXTENSION_ID]);
    expect(extensionIds(["--extension-id", a, "--copy", "--extension-id", b, "--extension-id", a])).toEqual([a, b, DEV_EXTENSION_ID]);
    expect(extensionIds(["--extension-id", "nope"])).toBeUndefined();
    expect(extensionIds(["--extension-id"])).toBeUndefined();
  });

  it("copies the host scripts with a package.json that marks them as ES modules", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "copy-"));
    try {
      fs.mkdirSync(path.join(tmp, "src"));
      for (const f of ["hub.js", "browser-mcp.js", "notes.txt"]) fs.writeFileSync(path.join(tmp, "src", f), f);
      copyHostFiles(path.join(tmp, "src"), path.join(tmp, "dest", "host"));
      expect(fs.readdirSync(path.join(tmp, "dest", "host")).sort()).toEqual(["browser-mcp.js", "hub.js", "package.json"]);
      expect(JSON.parse(fs.readFileSync(path.join(tmp, "dest", "host", "package.json"), "utf8"))).toEqual({ type: "module" });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("lists per-browser manifest dirs on linux (incl. snap) and mac, none on windows", () => {
    expect(manifestDirs("linux", "/home/u")).toContainEqual({
      dir: "/home/u/.config/google-chrome/NativeMessagingHosts",
      requires: "/home/u/.config/google-chrome",
    });
    expect(manifestDirs("linux", "/home/u")).toContainEqual({
      dir: "/home/u/snap/chromium/common/chromium/NativeMessagingHosts",
      requires: "/home/u/snap/chromium",
    });
    expect(manifestDirs("darwin", "/Users/u")).toContainEqual({
      dir: "/Users/u/Library/Application Support/Google/Chrome/NativeMessagingHosts",
      requires: "/Users/u/Library/Application Support/Google/Chrome",
    });
    expect(manifestDirs("win32", "C:\\Users\\u")).toEqual([]);
    expect(WINDOWS_REGISTRY_KEYS[0]).toBe("HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\dev.spdivn.ai_pilot");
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

  it("removes only our server from the MCP config", () => {
    const cfg = '{"x":1,"mcpServers":{"other":{"type":"http","url":"u"},"copilot-in-browser":{"type":"local"}}}';
    expect(JSON.parse(removeMcpServer(cfg)!)).toEqual({ x: 1, mcpServers: { other: { type: "http", url: "u" } } });
    expect(removeMcpServer('{"mcpServers":{"other":{}}}')).toBeUndefined();
    expect(removeMcpServer(undefined)).toBeUndefined();
    expect(() => removeMcpServer("{oops", "/h/mcp-config.json")).toThrow(/\/h\/mcp-config\.json.*copilot-in-browser/);
  });

  it("treats whitespace-only MCP config as empty", () => {
    expect(Object.keys(JSON.parse(mergeMcpConfig("  \n", entry)).mcpServers)).toEqual(["copilot-in-browser"]);
  });

  it("refuses to overwrite malformed MCP configs", () => {
    expect(() => mergeMcpConfig("{oops", entry, "/h/mcp-config.json")).toThrow(/\/h\/mcp-config\.json.*JSON/);
    expect(() => mergeMcpConfig("null", entry)).toThrow(/root/);
    expect(() => mergeMcpConfig("[]", entry)).toThrow(/root/);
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
