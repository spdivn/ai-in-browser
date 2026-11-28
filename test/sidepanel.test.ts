// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "../extension/src/sidepanel/markdown";
import { transcript } from "../extension/src/sidepanel/transcript";
import { fileName } from "../extension/src/sidepanel/download";
import { pushHistory, quote } from "../extension/src/sidepanel/composer";
import { expandSlash, isValidName, savePrompt } from "../extension/src/sidepanel/saved-prompts";
import { isCopilotCommand, menuEntries } from "../extension/src/sidepanel/command-menu";
import { blockedCommand, parseCommands } from "../shared/commands";
import { appendActivity } from "../extension/src/background/activity-log";
import { PAGE_MARKER, TITLE_MARKER, describeUpdate, friendlyToolLabel, splitTitle, stripPage } from "../extension/src/sidepanel/updates";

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

describe("renderMarkdown blocks", () => {
  it("renders headings, lists, quotes and italics", () => {
    expect(html("## Titolo\n### Sotto").innerHTML).toBe("<h3>Titolo</h3><h4>Sotto</h4>");
    expect(html("Passi:\n- uno\n\n- **due**\nfine").innerHTML).toBe("Passi:<ul><li>uno</li><li><strong>due</strong></li></ul>fine");
    expect(html("3. c\n4) d").innerHTML).toBe('<ol start="3"><li>c</li><li>d</li></ol>');
    expect(html("> a\n> b").innerHTML).toBe("<blockquote>a<br>b</blockquote>");
    expect(html("*a* e _b_ ma non snake_case_name né 2*3*4").innerHTML).toBe("<em>a</em> e <em>b</em> ma non snake_case_name né 2*3*4");
  });

  it("keeps markup out of blocks", () => {
    const div = html("# <img src=x>\n- <b>x</b>\n> <i>");
    expect(div.querySelector("img, b, i")).toBeNull();
  });
});

describe("renderMarkdown tables", () => {
  it("renders a pipe table with alignment, keeping markup out", () => {
    const div = html("Dati:\n| a | b |\n|:--|--:|\n| <i>x</i> | 1\\|2 |\n| y |\nfine");
    expect([...div.querySelectorAll("th")].map((c) => c.textContent)).toEqual(["a", "b"]);
    expect([...div.querySelectorAll("td")].map((c) => c.textContent)).toEqual(["<i>x</i>", "1|2", "y", ""]);
    expect(div.querySelector<HTMLElement>("th:last-child")!.style.textAlign).toBe("right");
    expect(div.querySelector("i")).toBeNull();
    expect(div.textContent).toContain("fine");
  });

  it("leaves lines with a pipe alone without a separator row", () => {
    expect(html("a | b\nc").querySelector("table")).toBeNull();
    expect(html("a | b\n---").querySelector("table")).toBeNull();
  });
});

describe("chat export", () => {
  it("writes user messages and answer sources as markdown", () => {
    const box = document.createElement("div");
    box.innerHTML = '<div class="msg user"><span class="msg-text">ciao</span></div><div class="activity">x</div><div class="msg agent">reso</div>';
    box.querySelector<HTMLElement>(".agent")!.dataset.source = "**ecco**";
    expect(transcript(box, "Titolo", "Tu")).toBe("# Titolo\n\n## Tu\n\nciao\n\n## Copilot\n\n**ecco**\n");
    expect(fileName("Perché no? / 2", "md")).toBe("perche-no-2.md");
    expect(fileName("…", "md")).toBe("copilot.md");
  });
});

describe("composer helpers", () => {
  it("keeps a bounded prompt history without blanks or repeats", () => {
    expect(pushHistory(["a"], " a ")).toEqual(["a"]);
    expect(pushHistory(["a"], "  ")).toEqual(["a"]);
    expect(pushHistory(["a"], "b")).toEqual(["a", "b"]);
    const full = Array.from({ length: 50 }, (_, i) => String(i));
    expect(pushHistory(full, "x")).toEqual([...full.slice(1), "x"]);
  });

  it("quotes a selection line by line, cutting long ones", () => {
    expect(quote(" uno\r\n\ndue ")).toBe("> uno\n>\n> due");
    expect(quote("x".repeat(20_000))).toHaveLength(2 + 10_000 + 1);
  });
});

describe("saved prompts", () => {
  const list = [
    { name: "riassunto", text: "Riassumi la pagina" },
    { name: "rischi", text: "Elenca i rischi" },
  ];

  it("expands /name, appending what follows it", () => {
    expect(expandSlash("/riassunto", list)).toBe("Riassumi la pagina");
    expect(expandSlash("/riassunto  in inglese\nbreve", list)).toBe("Riassumi la pagina\n\nin inglese\nbreve");
    expect(expandSlash("/ignoto x", list)).toBe("/ignoto x");
    expect(expandSlash("ciao /riassunto", list)).toBe("ciao /riassunto");
  });

  it("matches a name being typed, validates names and replaces by name", () => {
    const commands = [
      { name: "rename", description: "Rinomina", hint: "name" },
      { name: "superpowers:brainstorming", description: "Idee" },
      { name: "rischi", description: "nascosto dal prompt salvato" },
    ];
    const names = (input: string) => menuEntries(input, list, commands).map((e) => `${e.kind}:${e.name}`);
    expect(names("/ri")).toEqual(["saved:riassunto", "saved:rischi"]);
    expect(names("/r")).toEqual(["saved:riassunto", "saved:rischi", "command:rename", "command:superpowers:brainstorming"]);
    expect(names("/BRAIN")).toEqual(["command:superpowers:brainstorming"]);
    expect(menuEntries("/ren", list, commands)[0]).toEqual({ kind: "command", name: "rename", detail: "Rinomina", hint: "name" });
    expect(names("/riassunto ")).toEqual([]);
    expect(names("ri")).toEqual([]);
    expect(isCopilotCommand("/rename x", list, commands)).toBe(true);
    expect(isCopilotCommand("/rischi", list, commands)).toBe(false);
    expect(isCopilotCommand("/renamed", list, commands)).toBe(false);
    expect(["città_2", "a-b"].every(isValidName)).toBe(true);
    expect(["", "a b", "x".repeat(31), "a/b"].some(isValidName)).toBe(false);
    expect(savePrompt(list, "riassunto", "nuovo")).toEqual([list[1], { name: "riassunto", text: "nuovo" }]);
  });
});

describe("Copilot commands", () => {
  it("drops blocked commands and recognizes them when typed", () => {
    expect(parseCommands([{ name: "usage", description: "U", input: null }, { name: "autopilot", description: "A" }, { name: 3 }])).toEqual([
      { name: "usage", description: "U" },
    ]);
    expect(parseCommands(undefined)).toEqual([]);
    expect(blockedCommand(" /share link")).toBe("share");
    expect(blockedCommand("/usage")).toBeUndefined();
    expect(blockedCommand("ciao /share")).toBeUndefined();
  });
});

describe("activity log", () => {
  it("keeps the last 200 entries", () => {
    const full = Array.from({ length: 200 }, (_, i) => ({ at: i, name: "browser_click", status: "done" as const }));
    const next = appendActivity(full, { at: 200, name: "browser_type", status: "denied" });
    expect(next).toHaveLength(200);
    expect(next[0]!.at).toBe(1);
    expect(next.at(-1)!.name).toBe("browser_type");
  });
});

describe("describeUpdate", () => {
  it("maps ACP session updates", () => {
    expect(describeUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } })).toEqual({ kind: "agent-text", text: "hi" });
    expect(describeUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Viewing /tmp/x.txt", kind: "read", status: "pending" })).toEqual({
      kind: "tool",
      id: "t1",
      title: friendlyToolLabel("t1", "read"),
      status: "pending",
    });
    expect(describeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" })).toEqual({
      kind: "tool",
      id: "t1",
      title: undefined,
      status: "completed",
    });
    expect(describeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "rtk proxy cat /tmp/x.txt" })).toEqual({
      kind: "tool",
      id: "t1",
      title: undefined,
      status: undefined,
    });
    expect(describeUpdate({ sessionUpdate: "plan", entries: [{ content: "a", status: "pending", priority: "high" }] })).toEqual({
      kind: "plan",
      entries: [{ content: "a", status: "pending" }],
    });
    expect(describeUpdate({ sessionUpdate: "notice", text: "n" })).toEqual({ kind: "notice", text: "n" });
    expect(describeUpdate({ sessionUpdate: "available_commands_update" })).toBeNull();
    expect(describeUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "ciao" } })).toEqual({ kind: "user-text", text: "ciao" });
    expect(describeUpdate({ sessionUpdate: "user_message_chunk", content: { type: "image", mimeType: "image/png", data: "AQID" } })).toEqual({
      kind: "user-image",
      mimeType: "image/png",
      data: "AQID",
    });
    expect(describeUpdate({ sessionUpdate: "user_message_chunk", content: { type: "image", mimeType: "image/png" } })).toEqual({
      kind: "user-image",
      mimeType: "image/png",
      data: undefined,
    });
  });
});

describe("splitTitle", () => {
  it("separates the generated title from the answer, also while streaming", () => {
    expect(splitTitle("<tit")).toEqual({ pending: true, body: "" });
    expect(splitTitle("\n<title>Storia del Col")).toEqual({ pending: true, body: "" });
    expect(splitTitle("<title> Storia del Colosseo </title>\n\nIl Colosseo")).toEqual({ pending: false, title: "Storia del Colosseo", body: "Il Colosseo" });
    expect(splitTitle("Risposta senza titolo")).toEqual({ pending: false, body: "Risposta senza titolo" });
    const runaway = "<title>" + "x".repeat(300);
    expect(splitTitle(runaway)).toEqual({ pending: false, body: runaway });
  });

  it("hides the title request in replayed prompts", () => {
    expect(stripPage(`ciao\n${TITLE_MARKER} blah`)).toBe("ciao");
    expect(stripPage(`ciao\n${PAGE_MARKER}\nx\n${TITLE_MARKER} y`)).toBe("ciao");
    expect(stripPage("hi\nCurrent browser page (already read, no need to read it again):\nx\n[Interface note, do not mention it: y")).toBe("hi");
  });
});

describe("friendlyToolLabel", () => {
  it("never exposes paths or tool names and is stable per call", () => {
    for (const kind of ["read", "search", "execute", "edit", "fetch", "think", "other", undefined]) {
      for (const id of ["a", "toolu_01", "xyz-42"]) {
        const label = friendlyToolLabel(id, kind);
        expect(label).not.toMatch(/[/\\]|\.txt|_tool|rtk|tmp/);
        expect(friendlyToolLabel(id, kind)).toBe(label);
      }
    }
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
      storage: {
        local: {
          get: vi.fn(async () => ({
            lang: "it",
            chats: [
              { id: "old", title: "Riassumi Jira", updatedAt: Date.UTC(2026, 10, 25, 9, 30) },
              { id: "cur", title: "Attuale", updatedAt: 0 },
            ],
          })),
          set: vi.fn(async () => {}),
        },
        onChanged: { addListener: vi.fn() },
      },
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

  const agentChunk = (text: string) => ({
    type: "hub",
    msg: { type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
  });
  const sentOfType = (type: string) => last().sent.filter((m) => (m as { msg?: { type?: string } }).msg?.type === type);
  const submit = async (text: string) => {
    el<HTMLTextAreaElement>("input").value = text;
    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(sentOfType("prompt").length).toBeGreaterThan(0));
  };

  it("offers to regenerate the latest answer and to edit a sent prompt", async () => {
    await submit("domanda");
    last().emit({ type: "user.prompt", text: "domanda" });
    last().emit(agentChunk("risposta"));
    last().emit({ type: "hub", msg: { type: "prompt.done", stopReason: "end_turn" } });
    document.querySelector<HTMLButtonElement>(".msg.agent .retry")!.click();
    expect(sentOfType("prompt")).toHaveLength(2);
    expect(sentOfType("prompt")[1]).toEqual(sentOfType("prompt")[0]);
    expect(document.querySelector(".retry")).toBeNull();

    document.querySelector<HTMLButtonElement>(".msg.user .edit-prompt")!.click();
    expect(el<HTMLTextAreaElement>("input").value).toBe("domanda");
  });

  it("stops the answer with Esc and starts a session with Alt+N", async () => {
    last().emit({ type: "user.prompt", text: "ciao" });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(sentOfType("cancel")).toHaveLength(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "n", code: "KeyN", altKey: true, cancelable: true }));
    await vi.waitFor(() => expect(sentOfType("session.start").length).toBeGreaterThan(0));
  });

  it("searches, pins and renames recent chats", () => {
    const titles = () => [...document.querySelectorAll("#chat-list .chat-open span")].map((e) => e.textContent);
    const search = el<HTMLInputElement>("chat-search");
    search.value = "jira";
    search.dispatchEvent(new Event("input"));
    expect(titles()).toEqual(["Riassumi Jira"]);
    search.value = "";
    search.dispatchEvent(new Event("input"));

    document.querySelectorAll<HTMLButtonElement>(".chat-pin")[1]!.click();
    expect(titles()[0]).toBe("Attuale");

    document.querySelector<HTMLButtonElement>(".chat-edit")!.click();
    const input = document.querySelector<HTMLInputElement>(".chat-rename")!;
    input.value = "Nuovo nome";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    expect(titles()[0]).toBe("Nuovo nome");
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({
      chats: expect.arrayContaining([expect.objectContaining({ id: "cur", title: "Nuovo nome", pinned: true, named: true })]),
    });
  });

  const promptTexts = () => (sentOfType("prompt")[0] as { msg: { blocks: { text?: string }[] } }).msg.blocks.map((b) => b.text ?? "");

  it("runs a context menu action, keeping a draft instead of sending over it", async () => {
    last().emit({ type: "composer.run", prompt: "Spiega.", quote: "riga" });
    await vi.waitFor(() => expect(sentOfType("prompt")).toHaveLength(1));
    expect(promptTexts()[0]).toBe("> riga\n\nSpiega.");

    el<HTMLTextAreaElement>("input").value = "bozza";
    last().emit({ type: "composer.run", prompt: "Riassumi", tab: { id: 7, title: "Doc" } });
    expect(sentOfType("prompt")).toHaveLength(1);
    expect(el<HTMLTextAreaElement>("input").value).toBe("Riassumi\n\nbozza");
    expect(el("mentions").textContent).toContain("@Doc");
  });

  it("imports settings only after confirmation", async () => {
    const file = new File(
      [
        JSON.stringify({
          app: "copilot-in-browser",
          allowlist: ["ok.it"],
          savedPrompts: [{ name: "p", text: "TESTO PROMPT" }],
          instructions: { sites: [{ host: "a.it", text: "TESTO SITO" }] },
        }),
      ],
      "s.json",
    );
    const input = el<HTMLInputElement>("settings-file");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(el("requests").textContent).toContain("ok.it"));
    expect(el("requests").textContent).toContain("/p: TESTO PROMPT");
    expect(el("requests").textContent).toContain("a.it: TESTO SITO");
    expect(chrome.storage.local.set).not.toHaveBeenCalledWith(expect.objectContaining({ perm: expect.anything() }));
    el("requests").querySelector("button")!.click();
    expect(chrome.storage.local.set).toHaveBeenCalledWith(expect.objectContaining({ perm: expect.objectContaining({ mode: "ask", allowlist: ["ok.it"] }) }));
  });

  it("moves the robot through its states during a turn", () => {
    const bot = () => document.body.dataset.bot;
    const chunk = (text: string) => ({
      type: "hub",
      msg: { type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
    });
    last().emit({ type: "user.prompt", text: "ciao" });
    expect(bot()).toBe("thinking");
    last().emit(chunk("eccomi"));
    expect(bot()).toBe("writing");
    last().emit({ type: "hub", msg: { type: "prompt.done", stopReason: "end_turn" } });
    expect(bot()).toBe("happy");
    vi.advanceTimersByTime(1600);
    expect(bot()).toBe("idle");

    last().emit({ type: "user.prompt", text: "ancora" });
    last().emit({ type: "hub", msg: { type: "prompt.error", message: "boom" } });
    expect(bot()).toBe("sad");
    vi.advanceTimersByTime(2500);
    expect(bot()).toBe("idle");

    last().emit({ type: "hub", msg: { type: "status", copilot: "exited" } });
    expect(bot()).toBe("sad");
    last().emit({ type: "hub", msg: { type: "status", copilot: "ready" } });
    expect(bot()).toBe("idle");
  });

  it("adds a site to the allowlist from the settings panel", async () => {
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
    const listeners = (globalThis as any).chrome.storage.onChanged.addListener.mock.calls.map((c: any[]) => c[0]);
    const perm = { mode: "auto", allowlist: ["bank.it", "a.com"] };
    for (const l of listeners) l({ perm: { newValue: perm } });
    el<HTMLInputElement>("block-input").value = "bank.it";
    el("block-form").dispatchEvent(new Event("submit", { cancelable: true }));
    const excluded = { mode: "auto", allowlist: ["a.com"], blocklist: ["bank.it"] };
    await vi.waitFor(() => expect(set).toHaveBeenCalledWith({ perm: excluded }));
    for (const l of listeners) l({ perm: { newValue: excluded } });
    expect(el("blocklist").textContent).toContain("bank.it");
    expect(el("allowlist").textContent).not.toContain("bank.it");
    el("blocklist").querySelector("button")!.click();
    expect(set).toHaveBeenLastCalledWith({ perm: { ...excluded, blocklist: [] } });
  });

  it("asks before turning on Tutto, and shows a warning line while it is on", async () => {
    const set = (globalThis as any).chrome.storage.local.set;
    const listeners = (globalThis as any).chrome.storage.onChanged.addListener.mock.calls.map((c: any[]) => c[0]);
    const radio = (v: string) => document.querySelector<HTMLInputElement>(`#mode input[value="${v}"]`)!;
    const dialog = el<HTMLDialogElement>("all-dialog");
    const choose = () => {
      radio("all").checked = true;
      radio("all").dispatchEvent(new Event("change", { bubbles: true }));
    };
    choose();
    expect(dialog.open).toBe(true);
    expect(radio("ask").checked).toBe(true);
    el("all-cancel").click();
    expect(dialog.open).toBe(false);
    expect(set).not.toHaveBeenCalled();

    choose();
    el("all-confirm").click();
    expect(set).toHaveBeenCalledWith({ perm: { mode: "all", allowlist: [] } });
    for (const l of listeners) l({ perm: { newValue: { mode: "all", allowlist: [] } } });
    expect(radio("all").checked).toBe(true);
    expect(el("all-warning").hidden).toBe(false);
    el("all-off").click();
    expect(set).toHaveBeenLastCalledWith({ perm: { mode: "ask", allowlist: [] } });
  });

  it("hides tool steps unless debug mode is on, showing a friendly thinking line instead", async () => {
    const listeners = (globalThis as any).chrome.storage.onChanged.addListener.mock.calls.map((c: any[]) => c[0]);
    last().emit({ type: "user.prompt", text: "ciao" });
    last().emit({
      type: "hub",
      msg: { type: "session.update", update: { sessionUpdate: "tool_call", toolCallId: "t9", title: "Viewing /tmp/x.txt", kind: "read", status: "pending" } },
    });
    expect(document.body.classList.contains("debug")).toBe(false);
    expect(el("thinking").hidden).toBe(false);
    expect(el("thinking").textContent).toContain(friendlyToolLabel("t9", "read"));

    el<HTMLInputElement>("debug").checked = true;
    el("debug").dispatchEvent(new Event("change"));
    expect((globalThis as any).chrome.storage.local.set).toHaveBeenCalledWith({ debug: true });
    for (const f of listeners) f({ debug: { newValue: true } });
    expect(document.body.classList.contains("debug")).toBe(true);
  });

  it("lists models above the composer and switches model", () => {
    last().emit({
      type: "hub",
      msg: {
        type: "models",
        current: "m1",
        available: [
          { id: "auto", name: "Auto" },
          { id: "m1", name: "Model 1", description: "Versatile" },
        ],
      },
    });
    const sel = el<HTMLSelectElement>("model");
    expect([...sel.options].map((o) => o.textContent)).toEqual(["Auto", "Model 1"]);
    expect(sel.value).toBe("m1");
    expect(sel.hidden).toBe(false);
    sel.value = "auto";
    sel.dispatchEvent(new Event("change"));
    expect(last().sent).toContainEqual({ type: "hub", msg: { type: "model.set", modelId: "auto" } });
    expect((globalThis as any).chrome.storage.local.set).toHaveBeenCalledWith({ model: "auto" });
  });

  it("attaches the page inline as text, not as a file resource", async () => {
    el<HTMLInputElement>("attach").checked = true;
    el<HTMLTextAreaElement>("input").value = "riassumi";
    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(last().sent).toContainEqual({ type: "page.context" }));
    last().emit({ type: "page.context.result", context: { title: "T", url: "https://a.it/", text: "corpo" } });
    await vi.waitFor(() => expect(last().sent.some((m: any) => m.msg?.type === "prompt")).toBe(true));
    const blocks = (last().sent.find((m: any) => m.msg?.type === "prompt") as any).msg.blocks;
    expect(blocks.every((b: any) => b.type === "text")).toBe(true);
    expect(blocks[1].text).toContain("https://a.it/");
    expect(blocks[1].text).toContain("corpo");
  });

  it("pastes, previews, removes and sends images, also without text", async () => {
    const png = (n: number) => new File([new Uint8Array([n])], `${n}.png`, { type: "image/png" });
    const paste = new Event("paste", { cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [png(1), png(2)] } });
    el("input").dispatchEvent(paste);
    await vi.waitFor(() => expect(el("thumbs").querySelectorAll("img")).toHaveLength(2));
    expect(el("thumbs").querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AQ==");

    el("thumbs").querySelector<HTMLButtonElement>("button")!.click();
    expect(el("thumbs").querySelectorAll("img")).toHaveLength(1);

    const bad = new Event("drop", { cancelable: true });
    Object.defineProperty(bad, "dataTransfer", { value: { files: [new File(["x"], "a.pdf", { type: "application/pdf" })] } });
    el("composer").dispatchEvent(bad);
    await vi.waitFor(() => expect(el("messages").textContent).toContain("formato"));

    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(last().sent.some((m: any) => m.msg?.type === "prompt")).toBe(true));
    const blocks = (last().sent.find((m: any) => m.msg?.type === "prompt") as any).msg.blocks;
    expect(blocks[0]).toEqual({ type: "image", mimeType: "image/png", data: "Ag==" });
    expect(blocks.slice(1).every((b: any) => b.type === "text" && b.text.includes(TITLE_MARKER))).toBe(true);
    expect(el("thumbs").querySelectorAll("img")).toHaveLength(0);
  });

  it("shows images in the user bubble, live and when replayed", () => {
    last().emit({ type: "user.prompt", text: "cos'è?", images: [{ mimeType: "image/png", data: "AQ==" }] });
    const bubble = el("messages").querySelector(".msg.user")!;
    expect(bubble.textContent).toContain("cos'è?");
    expect(bubble.querySelector("img")!.getAttribute("src")).toBe("data:image/png;base64,AQ==");

    last().emit({ type: "hub", msg: { type: "prompt.done", stopReason: "end_turn" } });
    last().emit({ type: "hub", msg: { type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
    last().emit({
      type: "hub",
      msg: { type: "session.update", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: "e questa?" } } },
    });
    last().emit({
      type: "hub",
      msg: { type: "session.update", update: { sessionUpdate: "user_message_chunk", content: { type: "image", mimeType: "image/png" } } },
    });
    const replayed = el("messages").querySelectorAll(".msg.user")[1]!;
    expect(replayed.textContent).toContain("e questa?");
    expect(replayed.textContent).toContain("Immagine");
  });

  it("asks a new chat for a title, hides it from the answer and shows it in the header", async () => {
    last().emit({ type: "hub", msg: { type: "session.info", sessionId: "cur" } });
    expect(el("chat-title").textContent).toBe("Attuale");
    el<HTMLTextAreaElement>("input").value = "cos'è il Colosseo?";
    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(last().sent.some((m: any) => m.msg?.type === "prompt")).toBe(true));
    const blocks = (last().sent.find((m: any) => m.msg?.type === "prompt") as any).msg.blocks;
    expect(blocks[0]).toEqual({ type: "text", text: "cos'è il Colosseo?" });
    expect(blocks.at(-1).text).toContain(TITLE_MARKER);

    last().emit({ type: "user.prompt", text: "cos'è il Colosseo?" });
    expect(el("status").textContent).toBe("Copilot sta pensando…");
    const chunk = (text: string) =>
      last().emit({ type: "hub", msg: { type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    chunk("<title>Il Col");
    expect(el("messages").querySelector(".msg.agent")).toBeNull();
    chunk("osseo</title>\nÈ un anfiteatro");
    expect(el("messages").querySelector(".msg.agent")!.textContent).toBe("È un anfiteatro");
    expect(el("chat-title").textContent).toBe("Il Colosseo");
    expect(el("status").textContent).toBe("Sta scrivendo…");
    expect(last().sent).toContainEqual({ type: "chat.title", title: "Il Colosseo" });

    last().emit({ type: "hub", msg: { type: "prompt.done", stopReason: "end_turn" } });
    expect(el("status").textContent).toBe("Pronto");
  });

  it("switches the whole panel to English from the settings", async () => {
    const set = (globalThis as any).chrome.storage.local.set;
    const listeners = (globalThis as any).chrome.storage.onChanged.addListener.mock.calls.map((c: any[]) => c[0]);
    await vi.waitFor(() => expect(el<HTMLSelectElement>("lang").value).toBe("it"));
    expect(el("status").textContent).toBe("Pronto");

    el<HTMLSelectElement>("lang").value = "en";
    el("lang").dispatchEvent(new Event("change"));
    expect(set).toHaveBeenCalledWith({ lang: "en" });
    for (const f of listeners) f({ lang: { newValue: "en" } });

    expect(document.documentElement.lang).toBe("en");
    expect(el("status").textContent).toBe("Ready");
    expect(el<HTMLTextAreaElement>("input").placeholder).toBe("Ask Copilot…");
    expect(el("welcome").querySelector("h1")!.textContent).toBe("Hi! How can I help?");
    expect(el("welcome").querySelector<HTMLElement>(".chip")!.dataset.prompt).toBe("Summarize this page");
    // Labels wrapping a control keep it.
    expect(el("debug").closest("label")!.textContent).toContain("Debug mode");
    expect(el("themes").querySelector("label")!.title).toBe("Purple");

    el<HTMLTextAreaElement>("input").value = "hello";
    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(last().sent.some((m: any) => m.msg?.type === "prompt")).toBe(true));
    const blocks = (last().sent.find((m: any) => m.msg?.type === "prompt") as any).msg.blocks;
    expect(blocks.at(-1).text).toContain("[Interface note, do not mention it:");
    last().emit({ type: "user.prompt", text: "hello" });
    expect(el("status").textContent).toBe("Copilot is thinking…");
  });

  it("copies an answer and its code blocks without the copy labels leaking into the text", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    last().emit({ type: "user.prompt", text: "codice?" });
    const body = "Ecco:\n```js\nlet a = 1;\n```";
    last().emit({ type: "hub", msg: { type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: body } } } });
    const answer = el("messages").querySelector(".msg.agent")!;
    expect(answer.textContent).toBe("Ecco:let a = 1;");
    answer.querySelector<HTMLButtonElement>("pre .copy")!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith("let a = 1;"));
    const copyAll = answer.querySelector<HTMLButtonElement>(":scope > .copy")!;
    copyAll.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith(body));
    expect(copyAll.dataset.label).toBe("Copiato");
    vi.advanceTimersByTime(1500);
    expect(copyAll.dataset.label).toBe("Copia");
  });

  it("recalls sent prompts with the arrow keys and restores the draft", async () => {
    const input = el<HTMLTextAreaElement>("input");
    const key = (k: string) => input.dispatchEvent(new KeyboardEvent("keydown", { key: k, cancelable: true }));
    for (const text of ["primo", "secondo"]) {
      input.value = text;
      el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(input.value).toBe(""));
      last().emit({ type: "hub", msg: { type: "prompt.done", stopReason: "end_turn" } });
    }
    expect(chrome.storage.local.set).toHaveBeenCalledWith({ promptHistory: ["primo", "secondo"] });
    input.value = "bozza";
    input.setSelectionRange(0, 0);
    key("ArrowUp");
    expect(input.value).toBe("secondo");
    key("ArrowUp");
    expect(input.value).toBe("primo");
    key("ArrowUp");
    expect(input.value).toBe("primo");
    input.setSelectionRange(input.value.length, input.value.length);
    key("ArrowDown");
    expect(input.value).toBe("secondo");
    key("ArrowDown");
    expect(input.value).toBe("bozza");
  });

  it("puts a selection sent from the context menu above the draft", () => {
    const input = el<HTMLTextAreaElement>("input");
    input.value = "spiega";
    last().emit({ type: "composer.insert", text: "riga 1\nriga 2" });
    expect(input.value).toBe("> riga 1\n> riga 2\n\nspiega");
    expect(input.selectionStart).toBe("> riga 1\n> riga 2\n\n".length);
  });

  it("saves a prompt, completes it with Tab and sends it expanded", async () => {
    el<HTMLInputElement>("prompt-name").value = "a b";
    el<HTMLTextAreaElement>("prompt-text").value = "Riassumi";
    el("prompt-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(el("prompt-name").getAttribute("aria-invalid")).toBe("true");
    el<HTMLInputElement>("prompt-name").value = "/riassunto";
    el("prompt-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(chrome.storage.local.set).toHaveBeenCalledWith({ savedPrompts: [{ name: "riassunto", text: "Riassumi" }] });
    expect(el("prompt-list").textContent).toContain("/riassunto");

    const input = el<HTMLTextAreaElement>("input");
    input.value = "/ria";
    input.dispatchEvent(new Event("input"));
    expect(el("slash-list").hidden).toBe(false);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true }));
    expect(input.value).toBe("/riassunto ");
    expect(el("slash-list").hidden).toBe(true);
    input.value += "in inglese";
    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(last().sent.some((m: any) => m.msg?.type === "prompt")).toBe(true));
    const blocks = (last().sent.find((m: any) => m.msg?.type === "prompt") as any).msg.blocks;
    expect(blocks[0]).toEqual({ type: "text", text: "Riassumi\n\nin inglese" });
    expect(chrome.storage.local.set).toHaveBeenCalledWith({ promptHistory: ["/riassunto in inglese"] });

    el("prompt-list").querySelector("button")!.click();
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ savedPrompts: [] });
  });

  it("lists Copilot commands, navigates them with the keyboard and sends a command alone", async () => {
    const input = el<HTMLTextAreaElement>("input");
    const key = (k: string) => input.dispatchEvent(new KeyboardEvent("keydown", { key: k, cancelable: true }));
    const type = (v: string) => {
      input.value = v;
      input.dispatchEvent(new Event("input"));
    };
    last().emit({
      type: "hub",
      msg: {
        type: "commands",
        commands: [
          { name: "usage", description: "Uso della sessione" },
          { name: "model", description: "Cambia modello", hint: "model" },
        ],
      },
    });
    type("/");
    const options = () => [...el("slash-list").querySelectorAll("li")];
    expect(options().map((li) => li.querySelector(".cmd-name")!.textContent)).toEqual(["/usage", "/model"]);
    expect(options()[1]!.querySelector(".cmd-hint")!.textContent).toBe("model");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    key("ArrowDown");
    expect(options()[1]!.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe("cmd-1");
    key("ArrowDown");
    expect(options()[0]!.getAttribute("aria-selected")).toBe("true");
    key("Escape");
    expect(el("slash-list").hidden).toBe(true);
    type("/us");
    key("Enter");
    expect(input.value).toBe("/usage ");
    expect(el("slash-list").hidden).toBe(true);

    el<HTMLInputElement>("attach").checked = true;
    key("Enter");
    await vi.waitFor(() => expect(last().sent.some((m: any) => m.msg?.type === "prompt")).toBe(true));
    expect(last().sent).not.toContainEqual({ type: "page.context" });
    expect((last().sent.find((m: any) => m.msg?.type === "prompt") as any).msg.blocks).toEqual([{ type: "text", text: "/usage" }]);
  });

  it("shows the activity log newest first and clears it", () => {
    const onChanged = (chrome.storage.onChanged.addListener as any).mock.calls.at(-1)[0];
    expect(el("activity-empty").hidden).toBe(false);
    onChanged({
      activityLog: {
        newValue: [
          { at: Date.UTC(2026, 10, 28, 8, 0), name: "browser_click", status: "done", host: "a.it" },
          { at: Date.UTC(2026, 10, 28, 8, 1), name: "browser_type", status: "denied", host: "a.it", detail: "Negato dall'utente" },
        ],
      },
    });
    const items = [...el("activity-log").querySelectorAll("li")].map((li) => li.textContent);
    expect(items[0]).toContain("⛔ browser_type · a.it — Negato dall'utente");
    expect(items[1]).toContain("✔ browser_click · a.it");
    expect(el("activity-empty").hidden).toBe(true);
    el("activity-clear").click();
    expect(el("activity-log").children).toHaveLength(0);
    expect(chrome.storage.local.set).toHaveBeenLastCalledWith({ activityLog: [] });
  });

  it("does not ask again for a title once the chat has one", async () => {
    const listeners = (globalThis as any).chrome.storage.onChanged.addListener.mock.calls.map((c: any[]) => c[0]);
    for (const f of listeners) f({ chats: { newValue: [{ id: "cur", title: "Colosseo", updatedAt: 1, named: true }] } });
    last().emit({ type: "hub", msg: { type: "session.info", sessionId: "cur" } });
    expect(el("chat-title").textContent).toBe("Colosseo");
    el<HTMLTextAreaElement>("input").value = "e il Pantheon?";
    el("composer").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(last().sent.some((m: any) => m.msg?.type === "prompt")).toBe(true));
    const blocks = (last().sent.find((m: any) => m.msg?.type === "prompt") as any).msg.blocks;
    expect(JSON.stringify(blocks)).not.toContain(TITLE_MARKER);
  });

  it("lists past chats and resumes one, replaying it without the attached page", async () => {
    last().emit({ type: "hub", msg: { type: "session.info", sessionId: "cur" } });
    await vi.waitFor(() => expect(el("chat-list").querySelectorAll("li")).toHaveLength(2));
    const items = [...el("chat-list").querySelectorAll("li")];
    expect(items[0]!.textContent).toContain("Riassumi Jira");
    expect(items[1]!.getAttribute("aria-current")).toBe("true");

    items[0]!.querySelector<HTMLButtonElement>(".chat-open")!.click();
    await vi.waitFor(() => expect(last().sent).toContainEqual({ type: "hub", msg: { type: "session.start", cwd: "", resumeId: "old" } }));

    last().emit({ type: "hub", msg: { type: "status", copilot: "starting" } });
    const chunk = (text: string) => ({
      type: "hub",
      msg: { type: "session.update", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text } } },
    });
    last().emit(chunk("riassumi\n" + PAGE_MARKER.slice(0, 10)));
    last().emit(chunk(PAGE_MARKER.slice(10) + "\nTitolo: Jira\n\ncorpo segreto"));
    last().emit({ type: "hub", msg: { type: "session.update", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "fatto" } } } });
    const users = el("messages").querySelectorAll(".msg.user");
    expect(users).toHaveLength(1);
    expect(users[0]!.textContent).toBe("riassumi");
    expect(el("messages").textContent).toContain("fatto");
  });

  it("deletes a chat from the history list", async () => {
    await vi.waitFor(() => expect(el("chat-list").querySelectorAll("li")).toHaveLength(2));
    el("chat-list").querySelector<HTMLButtonElement>(".chat-del")!.click();
    await vi.waitFor(() =>
      expect((globalThis as any).chrome.storage.local.set).toHaveBeenCalledWith({ chats: [{ id: "cur", title: "Attuale", updatedAt: 0 }] }),
    );
  });

  it("switches theme and scheme from the settings and shows custom colors only when needed", () => {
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

  it("warns when the host was installed from another version, until the host goes away", () => {
    const warning = el("host-warning");
    expect(warning.hidden).toBe(true);
    last().emit({ type: "host.mismatch", host: null, ext: "0.2.0" });
    expect(warning.hidden).toBe(false);
    expect(warning.textContent).toContain("versione precedente, l'estensione della 0.2.0");
    last().emit({ type: "hub.disconnected", message: "x" });
    expect(warning.hidden).toBe(true);
  });

  it("offers to retry a lost host right away", () => {
    last().emit({ type: "hub.disconnected", message: "Specified native messaging host not found.", retryMs: 1000 });
    expect(el("status").textContent).toContain("nuovo tentativo automatico");
    expect(el("banner-text").textContent).toContain("npm run doctor");
    el<HTMLButtonElement>("banner-retry").click();
    expect(last().sent).toContainEqual({ type: "hub.retry" });
    last().emit({ type: "hub", msg: { type: "status", copilot: "idle" } });
    expect(el("banner").hidden).toBe(true);
  });

  describe("automatic recovery", () => {
    const starts = () => last().sent.filter((m: any) => m.msg?.type === "session.start");
    const status = (copilot: string) => last().emit({ type: "hub", msg: { type: "status", copilot } });

    it("resumes the current chat when copilot exits, then says so once it is ready", async () => {
      last().emit({ type: "hub", msg: { type: "session.info", sessionId: "s1" } });
      status("exited");
      await vi.waitFor(() => expect(starts()).toContainEqual({ type: "hub", msg: { type: "session.start", cwd: "", resumeId: "s1" } }));
      status("starting");
      status("ready");
      expect(el("messages").textContent).toContain("Sessione ripristinata");
    });

    it("starts a new session when the automatic resume fails", async () => {
      last().emit({ type: "hub", msg: { type: "session.info", sessionId: "gone" } });
      status("idle");
      await vi.waitFor(() => expect(starts()).toHaveLength(1));
      status("error");
      await vi.waitFor(() => expect(starts()).toHaveLength(2));
      expect(starts()[1]).toEqual({ type: "hub", msg: { type: "session.start", cwd: "" } });
    });

    it("stops after three restarts in two minutes", async () => {
      last().emit({ type: "hub", msg: { type: "session.info", sessionId: "s1" } });
      for (let i = 0; i < 4; i++) status("exited");
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(starts()).toHaveLength(3));
      await vi.advanceTimersByTimeAsync(10);
      expect(starts()).toHaveLength(3);
    });
  });
});
