// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditPage } from "../extension/src/background/audit-page";
import { overlayView } from "../extension/src/background/overlay-labels";
import { describeAction } from "../extension/src/background/permissions";
import { markUntrusted } from "../extension/src/background/untrusted";
import { fakeChrome } from "./chrome-debugger.fake";
import { pageTexts } from "../extension/src/background/page-texts";

const tx = pageTexts();

vi.mock("../extension/src/background/overlay", () => ({ hideOverlay: async () => false, glideCursor: async () => {}, pointAt: async () => {} }));

describe("browser_audit", () => {
  it("reports the defects with a selector for each, and nothing about elements that are fine or hidden", () => {
    document.documentElement.removeAttribute("lang");
    document.title = "T";
    document.body.innerHTML = `<h1>Titolo</h1><h3>Salto</h3>
      <img src="a.png"><img src="b.png" alt="">
      <input name="email"><label for="n">Nome</label><input id="n">
      <button class="icon"></button><button>Ok</button><a href="/x"><img src="c.png" alt="Home"></a>
      <div id="d"></div><div id="d"></div>
      <div hidden><button></button></div>`;
    const report = auditPage(tx);
    expect(report).toContain("lang");
    expect(report).toContain('Images without alt (1)\n- img[src="a.png"]');
    expect(report).toContain('Fields without a label (1)\n- input[name="email"]');
    expect(report).toContain("Buttons and links without an accessible name (1)\n- button.icon");
    expect(report).toContain("#d used 2 times");
    expect(report).toContain("h1 followed by h3");
  });

  it("says so when there is nothing to report", () => {
    document.documentElement.lang = "it";
    document.title = "T";
    document.head.innerHTML += `<meta name="viewport" content="width=device-width">`;
    document.body.innerHTML = "<h1>Titolo</h1><button>Ok</button>";
    expect(auditPage(tx)).toMatch(/^No problems found\./);
  });

  it("is page content, as are the performance figures", () => {
    for (const name of ["browser_audit", "browser_performance"]) {
      const marked = markUntrusted(name, { ok: true, content: [{ type: "text", text: "x" }] });
      expect(marked.ok && marked.content[0]).toMatchObject({ text: expect.stringContaining("<page_content>") });
    }
  });
});

describe("browser_emulate", () => {
  let fake: ReturnType<typeof fakeChrome>;
  let exec: typeof import("../extension/src/background/tool-executor").executeTool;
  const calls = (method: string) => fake.chrome.debugger.sendCommand.mock.calls.filter((c) => c[1] === method).map((c) => c[2]);

  beforeEach(async () => {
    vi.resetModules();
    fake = fakeChrome();
    vi.stubGlobal("chrome", fake.chrome);
    exec = (await import("../extension/src/background/tool-executor")).executeTool;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("emulates media features and a slow network on a held session, and resets what a later call omits", async () => {
    await exec("browser_emulate", { colorScheme: "dark", reducedMotion: "reduce", network: "slow-3g", cpuThrottle: 4 }, 1);
    expect(fake.attached.has(1)).toBe(true);
    expect(calls("Emulation.setEmulatedMedia")[0]).toEqual({
      media: "",
      features: [
        { name: "prefers-color-scheme", value: "dark" },
        { name: "prefers-reduced-motion", value: "reduce" },
      ],
    });
    expect(calls("Network.emulateNetworkConditions")[0]).toMatchObject({ offline: false, latency: 2000 });
    expect(calls("Emulation.setCPUThrottlingRate")[0]).toEqual({ rate: 4 });

    const reset = await exec("browser_emulate", {}, 1);
    expect(calls("Emulation.setEmulatedMedia")[1]).toEqual({ media: "", features: [] });
    expect(calls("Network.emulateNetworkConditions")[1]).toEqual({ offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    expect(calls("Emulation.setCPUThrottlingRate")[1]).toEqual({ rate: 1 });
    expect(reset.ok).toBe(true);
  });

  it("goes offline and emulates print", async () => {
    await exec("browser_emulate", { network: "offline", media: "print" }, 1);
    expect(calls("Network.emulateNetworkConditions")[0]).toMatchObject({ offline: true });
    expect(calls("Emulation.setEmulatedMedia")[0]).toMatchObject({ media: "print" });
  });

  it("refuses an absurd CPU slowdown before attaching", async () => {
    await expect(exec("browser_emulate", { cpuThrottle: 1000 }, 1)).resolves.toMatchObject({ ok: false });
    expect(fake.chrome.debugger.attach).not.toHaveBeenCalled();
  });

  it("is spelled out in the confirmation and shown on the page", () => {
    const text = describeAction("browser_emulate", { colorScheme: "dark", network: "offline" }, "https://a.it/");
    expect(text).toContain("colorScheme=dark");
    expect(text).toContain("network=offline");
    expect(text).toContain("a.it");
    expect(describeAction("browser_emulate", {}, "https://a.it/")).toMatch(/Restore/);
    expect(overlayView("browser_emulate", {})?.label).toBe("Emulating");
  });
});
