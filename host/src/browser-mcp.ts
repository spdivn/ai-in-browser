import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MCP_SERVER_NAME, PANEL_ENV, SOCKET_ENV } from "../../shared/constants";
import { TOOLS } from "../../shared/tools";
import { HubClient } from "./ipc-client";
import { toMcpResult, zodShape } from "./mcp-helpers";
import { socketPath, tokenPath } from "./paths";

let token = "";
try {
  token = fs.readFileSync(tokenPath(), "utf8").trim();
} catch {
  /* reported per call below */
}

// The panel's copilot gets its hub's private socket; the terminal's goes to the shared one.
const client = new HubClient(process.env[SOCKET_ENV] || socketPath(), token, process.env[PANEL_ENV] === "1");
const server = new McpServer({ name: MCP_SERVER_NAME, version: "0.1.0" });

for (const spec of TOOLS) {
  const annotations = { readOnlyHint: spec.kind === "read" };
  server.registerTool(spec.name, { description: spec.description, inputSchema: zodShape(spec), annotations }, async (args) => {
    if (!token) return toMcpResult({ ok: false, error: "Token mancante: esegui `npx copilot-in-browser-host` (o `npm run setup`)." });
    return toMcpResult(await client.call(spec.name, args as Record<string, unknown>));
  });
}

// The open socket to the hub would keep us running after copilot left: close it, so the hub knows.
process.stdin.on("end", () => client.close());
await server.connect(new StdioServerTransport());
