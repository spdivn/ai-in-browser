// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

describe("the button next to selected text", () => {
  it("replaces one left by a disconnected copy, and a disconnected copy shows none", async () => {
    const runtime: { id?: string; sendMessage: () => Promise<void> } = { id: "ext", sendMessage: async () => {} };
    vi.stubGlobal("chrome", { runtime, storage: { local: { get: async () => ({}) }, onChanged: { addListener: () => {} } } });
    await import("../extension/src/content/selection-button");
    await new Promise((r) => setTimeout(r, 0));
    document.body.innerHTML = "<p>testo da scegliere</p>";
    const left = document.documentElement.appendChild(document.createElement("cib-selection"));
    const rect = { width: 10, height: 10, bottom: 10, right: 50 } as DOMRect;
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      toString: () => "testo",
      getRangeAt: () => ({ getBoundingClientRect: () => rect }),
    } as unknown as Selection);
    const select = async () => {
      // Only a real user's mouse counts.
      const up = new MouseEvent("mouseup", { bubbles: true });
      Object.defineProperty(up, "isTrusted", { value: true });
      document.dispatchEvent(up);
      await new Promise((r) => setTimeout(r, 5));
    };
    await select();
    expect(left.isConnected).toBe(false);
    expect(document.querySelectorAll("cib-selection")).toHaveLength(1);
    delete runtime.id;
    await select();
    expect(document.querySelectorAll("cib-selection")).toHaveLength(0);
  });
});
