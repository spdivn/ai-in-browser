import { describe, expect, it } from "vitest";
import { WINDOWS_REGISTRY_KEYS, isValidExtensionId, launcherScript, manifestDirs, mergeMcpConfig, nativeManifest } from "../host/src/install-lib";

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

  it("lists per-browser manifest dirs on linux and mac, none on windows", () => {
    expect(manifestDirs("linux", "/home/u")).toContain("/home/u/.config/google-chrome/NativeMessagingHosts");
    expect(manifestDirs("darwin", "/Users/u")).toContain("/Users/u/Library/Application Support/Google/Chrome/NativeMessagingHosts");
    expect(manifestDirs("win32", "C:\\Users\\u")).toEqual([]);
    expect(WINDOWS_REGISTRY_KEYS[0]).toBe("HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.github.copilot_in_browser");
  });

  it("creates launchers that pin the absolute node path", () => {
    expect(launcherScript("linux", "/n/node", "/d/hub.js")).toEqual({ fileName: "hub.sh", content: '#!/bin/sh\nexec "/n/node" "/d/hub.js" "$@"\n' });
    expect(launcherScript("win32", "C:\\n\\node.exe", "C:\\d\\hub.js")).toEqual({ fileName: "hub.bat", content: '@echo off\r\n"C:\\n\\node.exe" "C:\\d\\hub.js" %*\r\n' });
  });

  it("merges the MCP server entry without touching others", () => {
    const merged = JSON.parse(mergeMcpConfig('{"mcpServers":{"other":{"type":"http","url":"u"}}}', { command: "/n/node", args: ["/d/browser-mcp.js"] }));
    expect(merged.mcpServers.other).toEqual({ type: "http", url: "u" });
    expect(merged.mcpServers["copilot-in-browser"]).toEqual({ type: "local", command: "/n/node", args: ["/d/browser-mcp.js"], tools: ["*"] });
    expect(JSON.parse(mergeMcpConfig(undefined, { command: "n", args: [] })).mcpServers["copilot-in-browser"].command).toBe("n");
  });

  it("validates extension ids", () => {
    expect(isValidExtensionId("abcdefghijklmnopabcdefghijklmnop")).toBe(true);
    expect(isValidExtensionId("xyz")).toBe(false);
  });
});
