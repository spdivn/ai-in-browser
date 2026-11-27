import { describe, expect, it } from "vitest";
import { addToAllowlist, addToBlocklist, decide, describeAction, hostOf, isBlockedUrl, isExcluded } from "../extension/src/background/permissions";

describe("permissions", () => {
  it("blocks internal pages and the web store for every tool", () => {
    for (const u of [
      "chrome://settings",
      "chrome-extension://abc/x.html",
      "https://chromewebstore.google.com/detail/x",
      "https://chrome.google.com/webstore/x",
      "edge://flags",
    ]) {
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

  it("never lets the allowlist cover browser_evaluate", () => {
    const s = { mode: "auto" as const, allowlist: ["a.com"] };
    expect(decide(s, "action", "https://a.com", "browser_evaluate")).toEqual({ decision: "ask", canAlwaysAllow: false });
    expect(decide({ ...s, mode: "readonly" }, "action", "https://a.com", "browser_evaluate").decision).toBe("deny");
    expect(decide(s, "action", "https://a.com", "browser_click")).toEqual({ decision: "allow" });
  });

  it("denies everything, reads included, on excluded sites and their subdomains", () => {
    const s = { mode: "auto" as const, allowlist: ["a.com"], blocklist: ["bank.it"] };
    for (const url of ["https://bank.it/conto", "https://www.bank.it"]) {
      expect(isExcluded(s, url)).toBe(true);
      expect(decide(s, "read", url).decision).toBe("deny");
      expect(decide(s, "action", url, "browser_navigate").decision).toBe("deny");
    }
    expect(isExcluded(s, "https://notbank.it")).toBe(false);
    expect(isExcluded({ mode: "auto", allowlist: [] }, "https://bank.it")).toBe(false);
  });

  it("keeps a site in only one of the two lists", () => {
    const allowed = addToAllowlist({ mode: "auto", allowlist: [] }, "a.com");
    const excluded = addToBlocklist(allowed, "a.com");
    expect(excluded).toMatchObject({ allowlist: [], blocklist: ["a.com"] });
    expect(addToBlocklist(excluded, "a.com").blocklist).toEqual(["a.com"]);
    expect(addToAllowlist(excluded, "a.com")).toMatchObject({ allowlist: ["a.com"], blocklist: [] });
  });

  it("describes actions for confirmation cards", () => {
    expect(hostOf("https://www.x.it/p")).toBe("www.x.it");
    expect(describeAction("browser_click", { ref: "e3" }, "https://x.it")).toBe("Click su e3 in x.it");
    expect(describeAction("browser_navigate", { url: "https://y.it" }, "https://y.it")).toBe("Navigare a https://y.it");
    const code = `const a = 1;\n${"x".repeat(500)}`;
    expect(describeAction("browser_evaluate", { code }, "https://x.it")).toBe(`Eseguire JavaScript su x.it:\n${code}`);
    expect(describeAction("browser_set_viewport", { width: 402 }, "https://x.it")).toBe("Impostare il viewport a 402×900 su x.it");
    expect(describeAction("browser_set_viewport", {}, "https://x.it")).toBe("Ripristinare il viewport su x.it");
  });
});
