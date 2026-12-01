#!/usr/bin/env node
// Stand-in for `copilot --acp` in end-to-end tests: speaks ACP (NDJSON JSON-RPC) on stdio and, instead
// of a model, runs the prompt as a script of browser_* calls through the real browser-mcp server.
// Prompt text = JSON array of steps: { "tool": "browser_click", "args": { "ref": "$name" }, "as": "name" }.
// "$name" in args is replaced by the first ref ([e12]) found in the result of the step saved `as` name.
// The answer is one agent_message_chunk "RESULT <json>" with { ok, text } per step, also appended as one line to
// $FAKE_COPILOT_RESULTS (if set) so tests read it unchanged by the panel's markdown. Non-JSON prompts are echoed.
// $FAKE_COPILOT_DEMO (store screenshots): JSON file mapping a prompt to { steps, answer }; that prompt runs the steps
// (with "$name" refs, as above) and then answers with the markdown `answer`, as a real session would look.
// Next to that file it keeps the prompts (replayed by session/load) and its PID (fake-copilot.pid), for recovery tests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const SESSION_ID = "fake-session";
const MODELS = process.env.FAKE_COPILOT_DEMO
  ? { availableModels: [{ modelId: "auto", name: "Auto" }], currentModelId: "auto" }
  : { availableModels: [{ modelId: "fake-model", name: "Fake model" }], currentModelId: "fake-model" };

const write = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
/** The open session: SESSION_ID, or in demo mode a new id per chat so the panel titles each one after its first prompt. */
let sessionId = SESSION_ID;
const update = (u) => write({ method: "session/update", params: { sessionId, update: u } });

const stateDir = process.env.FAKE_COPILOT_RESULTS ? path.dirname(process.env.FAKE_COPILOT_RESULTS) : undefined;
const historyFile = stateDir && path.join(stateDir, "fake-copilot-history.jsonl");

let mcp;
let cancelled = false;

async function connectMcp() {
  if (mcp) return mcp;
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const home = process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot");
  const server = JSON.parse(fs.readFileSync(path.join(home, "mcp-config.json"), "utf8")).mcpServers["copilot-in-browser"];
  const client = new Client({ name: "fake-copilot", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env: process.env, stderr: "ignore" }));
  mcp = client;
  return client;
}

/** Replaces "$name" string values (also nested in arrays and objects) with the first ref found in the saved result `name`. */
export function resolveArgs(args, saved) {
  const resolve = (v) => {
    if (typeof v === "string" && v.startsWith("$")) {
      const ref = /\[((?:f\d+)?e\d+)\]/.exec(saved[v.slice(1)] ?? "")?.[1];
      if (!ref) throw new Error(`Nessun ref per ${v}`);
      return ref;
    }
    if (Array.isArray(v)) return v.map(resolve);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
    return v;
  };
  return resolve(args ?? {});
}

/** The steps of a scripted prompt, or undefined for free text. */
export function parseSteps(text) {
  try {
    const steps = JSON.parse(text);
    return Array.isArray(steps) && steps.every((s) => s && typeof s.tool === "string") ? steps : undefined;
  } catch {
    return undefined;
  }
}

const COMMANDS = [
  { name: "usage", description: "Display session usage metrics", input: null },
  { name: "model", description: "Select AI model", input: { hint: "model" } },
  { name: "rename", description: "Rename the current session", input: { hint: "name" } },
  { name: "allow-all", description: "Enable all permissions", input: null },
  { name: "superpowers:brainstorming", description: "Explore ideas before building", input: null },
];
const announceCommands = () => update({ sessionUpdate: "available_commands_update", availableCommands: COMMANDS });

/** Replays the stored turns as Copilot does on session/load, before the response: each prompt, then a short answer. */
function replayHistory() {
  const lines = historyFile && fs.existsSync(historyFile) ? fs.readFileSync(historyFile, "utf8").split("\n").filter(Boolean) : [];
  for (const line of lines) {
    const texts = JSON.parse(line);
    for (const text of texts) update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    const first = texts[0] ?? "";
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: parseSteps(first.trim()) ? "REPLAYED" : `ECHO ${first}` } });
  }
}

const asked = new Map();
let askSeq = 0;
/** Asks the client to fill in a form, as Copilot's ask_user tool does. */
const askForm = (message, requestedSchema) =>
  new Promise((resolve) => {
    const id = `ask-${++askSeq}`;
    asked.set(id, resolve);
    write({ id, method: "elicitation/create", params: { sessionId, mode: "form", message, requestedSchema } });
  });

/** The demo script for a prompt, from the $FAKE_COPILOT_DEMO file. */
function demoScript(text) {
  if (!process.env.FAKE_COPILOT_DEMO) return undefined;
  return JSON.parse(fs.readFileSync(process.env.FAKE_COPILOT_DEMO, "utf8"))[text];
}

async function runPrompt(blocks) {
  cancelled = false;
  if (historyFile) fs.appendFileSync(historyFile, JSON.stringify(blocks.filter((b) => b.type === "text").map((b) => b.text)) + "\n");
  const text = blocks.find((b) => b.type === "text")?.text ?? "";
  if (text.trim() === "/usage") {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Session Usage: 0 premium requests" } });
    return "end_turn";
  }
  if (text.trim() === "ASK") {
    const city = { type: "string", title: "City", enum: ["Milano", "Roma", "Napoli"] };
    const first = await askForm("Which city?", { type: "object", properties: { city } });
    const second = await askForm("Details?", { type: "object", properties: { name: { type: "string", title: "Name" } }, required: ["name"] });
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `ANSWERS ${JSON.stringify([first, second])}` } });
    return "end_turn";
  }
  const demo = demoScript(text.trim());
  if (demo) {
    const saved = {};
    for (const [i, step] of (demo.steps ?? []).entries()) {
      const toolCallId = `demo-${Date.now()}-${i}`;
      update({ sessionUpdate: "tool_call", toolCallId, title: step.tool, kind: "other", status: "in_progress" });
      let ok = false;
      try {
        const res = await (await connectMcp()).callTool({ name: step.tool, arguments: resolveArgs(step.args, saved) }, undefined, { timeout: 120_000 });
        ok = !res.isError;
        if (step.as) saved[step.as] = res.content.map((c) => c.text ?? "").join("\n");
      } catch {
        // Shown as a failed step.
      }
      update({ sessionUpdate: "tool_call_update", toolCallId, status: ok ? "completed" : "failed" });
    }
    for (const chunk of demo.answer.match(/[\s\S]{1,80}/g) ?? []) update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } });
    return "end_turn";
  }
  const steps = parseSteps(text.trim());
  if (!steps) {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `ECHO ${text}` } });
    update({ sessionUpdate: "usage_update", used: 152_000, size: 200_000 });
    return "end_turn";
  }
  const results = [];
  const saved = {};
  for (const [i, step] of steps.entries()) {
    if (cancelled) return "cancelled";
    const toolCallId = `call-${Date.now()}-${i}`;
    update({ sessionUpdate: "tool_call", toolCallId, title: step.tool, kind: "other", status: "in_progress" });
    let result;
    try {
      const client = await connectMcp();
      const res = await client.callTool({ name: step.tool, arguments: resolveArgs(step.args, saved) }, undefined, { timeout: 120_000 });
      const textOut = res.content.map((c) => (c.type === "text" ? c.text : `<${c.type} ${c.mimeType ?? ""}>`)).join("\n");
      const images = res.content.filter((c) => c.type === "image").map((c) => c.data);
      result = { ok: !res.isError, text: textOut, ...(step.keepImage && images.length ? { images } : {}) };
    } catch (e) {
      result = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    if (step.as) saved[step.as] = result.text;
    results.push(result);
    update({ sessionUpdate: "tool_call_update", toolCallId, status: result.ok ? "completed" : "failed" });
    if (!result.ok && !step.continueOnError) break;
  }
  if (process.env.FAKE_COPILOT_RESULTS) fs.appendFileSync(process.env.FAKE_COPILOT_RESULTS, JSON.stringify(results) + "\n");
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: `RESULT ${JSON.stringify(results.map((r) => ({ ...r, images: undefined })))}` },
  });
  return "end_turn";
}

export async function handle(msg) {
  if (msg.method === undefined) {
    asked.get(msg.id)?.(msg.result);
    asked.delete(msg.id);
    return;
  }
  if (msg.id === undefined) {
    if (msg.method === "session/cancel") cancelled = true;
    return;
  }
  try {
    let result;
    switch (msg.method) {
      case "initialize":
        result = { protocolVersion: 1, agentCapabilities: { loadSession: true } };
        break;
      case "session/load":
        if (msg.params?.sessionId !== SESSION_ID) {
          write({ id: msg.id, error: { code: -32002, message: `Session not found: ${msg.params?.sessionId}` } });
          return;
        }
        sessionId = SESSION_ID;
        announceCommands();
        replayHistory();
        result = { models: MODELS };
        break;
      case "session/new":
        sessionId = process.env.FAKE_COPILOT_DEMO ? `demo-${Date.now()}` : SESSION_ID;
        announceCommands();
        result = { sessionId, models: MODELS };
        break;
      case "session/set_model":
        result = {};
        break;
      case "session/prompt":
        result = { stopReason: await runPrompt(msg.params?.prompt ?? []) };
        break;
      default:
        write({ id: msg.id, error: { code: -32601, message: `Method not supported: ${msg.method}` } });
        return;
    }
    write({ id: msg.id, result });
  } catch (e) {
    write({ id: msg.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes("--version")) {
  console.log("fake-copilot 0.0.0");
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (stateDir) fs.writeFileSync(path.join(stateDir, "fake-copilot.pid"), String(process.pid));
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    void handle(msg);
  });
  rl.on("close", () => {
    void mcp?.close();
    process.exit(0);
  });
}
