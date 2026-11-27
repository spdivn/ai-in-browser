// Minimal MCP server for test/fake-copilot.test.ts: browser_find returns a ref, browser_click echoes it, browser_fail errors.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "copilot-in-browser", version: "0.0.0" });
server.registerTool("browser_find", { inputSchema: { query: z.string() } }, async ({ query }) => ({
  content: [{ type: "text", text: `button "${query}" [e7]` }],
}));
server.registerTool("browser_click", { inputSchema: { ref: z.string() } }, async ({ ref }) => ({ content: [{ type: "text", text: `clicked ${ref}` }] }));
server.registerTool("browser_fail", { inputSchema: {} }, async () => ({ content: [{ type: "text", text: "boom" }], isError: true }));
await server.connect(new StdioServerTransport());
