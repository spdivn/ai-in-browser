// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("settings page", () => {
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const changed = (changes: Record<string, unknown>) => {
    const [listener] = (chrome.storage.onChanged.addListener as any).mock.calls.at(-1);
    listener(Object.fromEntries(Object.entries(changes).map(([k, newValue]) => [k, { newValue }])));
  };

  beforeEach(async () => {
    vi.resetModules();
    const html = readFileSync("extension/static/settings.html", "utf8");
    document.body.innerHTML = html.slice(html.indexOf("<body"), html.indexOf("<script")).replace(/^<body[^>]*>/, "");
    vi.stubGlobal("chrome", {
      storage: {
        local: { get: vi.fn(async () => ({ lang: "it", perm: { mode: "ask", allowlist: [] } })), set: vi.fn(async () => {}) },
        onChanged: { addListener: vi.fn() },
      },
    });
    await import("../extension/src/settings/settings");
    await vi.waitFor(() => expect(el<HTMLSelectElement>("lang").value).toBe("it"));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows one section at a time", () => {
    expect(el("tab-general").hidden).toBe(false);
    el("tabbtn-log").click();
    expect(el("tab-log").hidden).toBe(false);
    expect(el("tab-general").hidden).toBe(true);
    expect(el("tabbtn-log").getAttribute("aria-selected")).toBe("true");
  });

  it("saves and removes prompts and instructions", () => {
    el<HTMLInputElement>("prompt-name").value = "a b";
    el<HTMLTextAreaElement>("prompt-text").value = "Riassumi";
    el("prompt-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(el("prompt-name").getAttribute("aria-invalid")).toBe("true");
    el<HTMLInputElement>("prompt-name").value = "/riassunto";
    el("prompt-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(chrome.storage.local.set).toHaveBeenCalledWith({ savedPrompts: [{ name: "riassunto", text: "Riassumi" }] });
    el("prompt-list").querySelector("button")!.click();
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ savedPrompts: [] });

    el<HTMLInputElement>("site-host").value = "https://A.it/x";
    el<HTMLTextAreaElement>("site-text").value = "Usa il tu";
    el("site-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ instructions: { global: "", sites: [{ host: "a.it", text: "Usa il tu" }] } });
  });

  it("adds a site to the allowlist ", async () => {
    const set = (globalThis as any).chrome.storage.local.set;
    const input = el<HTMLInputElement>("allow-input");
    input.value = "https://Jira.Example.com/browse/X";
    el("allow-form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(set).toHaveBeenCalledWith({ perm: { mode: "ask", allowlist: ["jira.example.com"], blocklist: [] } }));
    expect(input.value).toBe("");

    set.mockClear();
    input.value = "non valido";
    el("allow-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(set).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("excludes a site, moving it out of the allowlist, and removes it again", async () => {
    const set = (globalThis as any).chrome.storage.local.set;
    const perm = { mode: "auto", allowlist: ["bank.it", "a.com"] };
    changed({ perm });
    el<HTMLInputElement>("block-input").value = "bank.it";
    el("block-form").dispatchEvent(new Event("submit", { cancelable: true }));
    const excluded = { mode: "auto", allowlist: ["a.com"], blocklist: ["bank.it"] };
    await vi.waitFor(() => expect(set).toHaveBeenCalledWith({ perm: excluded }));
    changed({ perm: excluded });
    expect(el("blocklist").textContent).toContain("bank.it");
    expect(el("allowlist").textContent).not.toContain("bank.it");
    el("blocklist").querySelector("button")!.click();
    expect(set).toHaveBeenLastCalledWith({ perm: { ...excluded, blocklist: [] } });
  });

  it("shows the activity log newest first and clears it", () => {
    expect(el("activity-empty").hidden).toBe(false);
    changed({
      activityLog: [
        { at: Date.UTC(2026, 10, 28, 8, 0), name: "browser_click", status: "done", host: "a.it" },
        { at: Date.UTC(2026, 10, 28, 8, 1), name: "browser_type", status: "denied", host: "a.it", detail: "Negato dall'utente" },
      ],
    });
    const items = [...el("activity-log").querySelectorAll("li")].map((li) => li.textContent);
    expect(items[0]).toContain("⛔ browser_type · a.it — Negato dall'utente");
    expect(items[1]).toContain("✔ browser_click · a.it");
    expect(el("activity-empty").hidden).toBe(true);
    el("activity-clear").click();
    expect(el("activity-log").children).toHaveLength(0);
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ activityLog: [] });
  });

  it("switches theme and scheme and shows custom colors only when needed", () => {
    const set = (globalThis as any).chrome.storage.local.set;
    const custom = el("custom-colors");
    expect(custom.hidden).toBe(true);
    const radio = el("themes").querySelector<HTMLInputElement>('input[value="smeraldo"]')!;
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
    expect(set).toHaveBeenCalledWith({ theme: expect.objectContaining({ preset: "smeraldo", scheme: "system" }) });
    expect(document.documentElement.style.getPropertyValue("--brand-1")).not.toBe("");

    const c = el("themes").querySelector<HTMLInputElement>('input[value="custom"]')!;
    c.checked = true;
    c.dispatchEvent(new Event("change", { bubbles: true }));
    expect(custom.hidden).toBe(false);
    el<HTMLInputElement>("color-from").value = "#123456";
    el("color-from").dispatchEvent(new Event("input", { bubbles: true }));
    expect(set).toHaveBeenLastCalledWith({ theme: expect.objectContaining({ preset: "custom", custom: expect.objectContaining({ from: "#123456" }) }) });

    el<HTMLSelectElement>("scheme").value = "light";
    el("scheme").dispatchEvent(new Event("change"));
    expect(document.documentElement.dataset.scheme).toBe("light");

    el<HTMLInputElement>("contrast").checked = true;
    el("contrast").dispatchEvent(new Event("change"));
    expect(document.documentElement.dataset.contrast).toBe("high");
    expect(el("themes").hidden).toBe(true);
    expect(custom.hidden).toBe(true);
    expect(set).toHaveBeenLastCalledWith({ theme: expect.objectContaining({ contrast: true, scheme: "light" }) });
  });

  it("imports settings only after confirmation", async () => {
    const file = new File(
      [
        JSON.stringify({
          app: "copilot-in-browser",
          allowlist: ["ok.it"],
          savedPrompts: [{ name: "p", text: "TESTO PROMPT" }],
          instructions: { sites: [{ host: "a.it", text: "TESTO SITO" }] },
          qaSuites: [{ name: "carrello", cases: [{ action: "apri", expected: "si apre" }] }],
          profiles: [{ name: "shop", allowlist: ["shop.it"] }],
        }),
      ],
      "s.json",
    );
    const input = el<HTMLInputElement>("settings-file");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(el("import-summary").textContent).toContain("ok.it"));
    expect(el("import-summary").textContent).toContain("/p: TESTO PROMPT");
    expect(el("import-summary").textContent).toContain("a.it: TESTO SITO");
    expect(el("import-summary").textContent).toContain("carrello: apri => si apre");
    expect(el("import-summary").textContent).toContain("shop: shop.it · server MCP attivi");
    expect(el<HTMLDialogElement>("import-dialog").open).toBe(true);
    expect(chrome.storage.local.set).not.toHaveBeenCalledWith(expect.objectContaining({ perm: expect.anything() }));
    el("import-confirm").click();
    expect(chrome.storage.local.set).toHaveBeenCalledWith(
      expect.objectContaining({ qaSuites: [expect.objectContaining({ name: "carrello" })], profiles: [expect.objectContaining({ name: "shop" })] }),
    );
    expect(chrome.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({ perm: expect.objectContaining({ mode: "ask", allowlist: ["ok.it"] }) }));
  });

  it("says why a field was refused, and can bring back what was removed", () => {
    const input = el<HTMLInputElement>("block-input");
    input.value = "non valido";
    el("block-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(el("block-input-error").textContent).toContain("Scrivi un sito valido");
    expect(input.getAttribute("aria-describedby")).toBe("block-input-error");

    changed({ savedPrompts: [{ name: "uno", text: "Testo" }] });
    el("prompt-list").querySelector("button")!.click();
    document.querySelector<HTMLButtonElement>(".toast button")!.click();
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ savedPrompts: [{ name: "uno", text: "Testo" }] });
  });

  it("saves QA suites and project profiles", async () => {
    el<HTMLInputElement>("suite-name").value = "carrello";
    el<HTMLTextAreaElement>("suite-cases").value = "senza esito";
    el("suite-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(el("suite-cases-error").textContent).toContain("almeno un caso");
    el<HTMLTextAreaElement>("suite-cases").value = "apri => si apre ?? titolo=x";
    el("suite-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(el("suite-cases-error").textContent).toContain("Controllo sconosciuto: titolo=x");
    el<HTMLTextAreaElement>("suite-cases").value = "apri => si apre";
    el("suite-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ qaSuites: [{ name: "carrello", cases: [{ action: "apri", expected: "si apre" }] }] });

    el<HTMLInputElement>("suite-name").value = "url";
    el<HTMLTextAreaElement>("suite-cases").value = "apri => si apre";
    el<HTMLInputElement>("suite-url").value = "shop.it";
    el("suite-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(el("suite-url-error").textContent).toContain("http");
    el<HTMLInputElement>("suite-url").value = "https://shop.it/";
    el("suite-form").dispatchEvent(new Event("submit", { cancelable: true }));
    const saved = vi.mocked(chrome.storage.local.set).mock.calls.at(-1)![0] as { qaSuites: { name: string; url?: string }[] };
    expect(saved.qaSuites.at(-1)).toMatchObject({ name: "url", url: "https://shop.it/" });
    expect(el<HTMLInputElement>("suite-url").value).toBe("");

    el<HTMLInputElement>("profile-name").value = "shop";
    el("profile-form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() =>
      expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
        profiles: [{ name: "shop", folder: "", agent: "", contextTier: "", browserOnly: false, allowlist: [] }],
      }),
    );
  });
});
