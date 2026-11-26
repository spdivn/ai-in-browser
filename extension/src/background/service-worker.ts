import { HOST_NAME } from "../../../shared/constants";
import type { HubToExt, ToolResult } from "../../../shared/protocol";
import { toolByName } from "../../../shared/tools";
import type { ConfirmChoice, PanelToSw, SwToPanel } from "../messages";
import { DEFAULT_PERMISSIONS, addToAllowlist, decide, describeAction, hostOf, type PermissionState } from "./permissions";
import { executeTool, getPageContext, resolveToolUrl } from "./tool-executor";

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

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.storage.local.get("perm").then((r) => {
  if (r.perm) permState = r.perm as PermissionState;
});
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

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const spec = toolByName(name);
  if (!spec) return { ok: false, error: `Tool sconosciuto: ${name}` };
  const url = await resolveToolUrl(name, args).catch(() => undefined);
  const d = decide(permState, spec.kind, url);
  if (d.decision === "deny") {
    record({ type: "tool.activity", name, status: "denied", detail: d.reason });
    return { ok: false, error: d.reason };
  }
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
  }
  record({ type: "tool.activity", name, status: "running" });
  const result = await executeTool(name, args);
  record({ type: "tool.activity", name, status: result.ok ? "done" : "error", detail: result.ok ? undefined : result.error });
  return result;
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
    for (const [id, entry] of pending) if (id.startsWith("p")) entry.resolve(null);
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
        if (m.msg.type === "session.start") history = [];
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
