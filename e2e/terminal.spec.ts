import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { expect, root, test } from "./fixtures";

test("a terminal call through browser-mcp shows its card in the panel", async ({ panel, openSite, ext }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.setMode("ask");
  const client = new Client({ name: "e2e-terminal", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, "dist", "host", "browser-mcp.js")],
      env: ext.env as Record<string, string>,
    }),
  );
  try {
    expect((await client.listTools()).tools).toHaveLength(38);
    await client.callTool({ name: "browser_tab_select", arguments: { tabId } });
    const found = await client.callTool({ name: "browser_find", arguments: { query: "Invia" } });
    const ref = /\[(e\d+)\]/.exec((found.content as { text: string }[])[0].text)![1];
    const click = client.callTool({ name: "browser_click", arguments: { ref } });
    await panel.cards.getByRole("button", { name: "Consenti", exact: true }).click();
    expect((await click).isError).toBeFalsy();
    await expect(page.locator("#out")).toHaveText("Inviato: ");
  } finally {
    await client.close();
  }
});

test("what a terminal session set on a tab goes when it ends", async ({ panel, openSite, ext }) => {
  const { page, tabId } = await openSite("form.html");
  await panel.allowFixtureSite();
  const answer = () => page.evaluate(async () => (await fetch("/mocked-here")).text());
  const before = await answer();
  const client = new Client({ name: "e2e-terminal", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [path.join(root, "dist", "host", "browser-mcp.js")], env: ext.env as Record<string, string> }),
  );
  await client.callTool({ name: "browser_tab_select", arguments: { tabId } });
  const result = await client.callTool({ name: "browser_mock", arguments: { pattern: "*mocked-here*", body: "finto" } });
  expect(result.isError).toBeFalsy();
  expect(await answer()).toBe("finto");
  const closing = Date.now();
  await client.close();
  // It leaves by itself once copilot closes its input: the client would only kill it after 2 s.
  expect(Date.now() - closing).toBeLessThan(1500);
  await expect.poll(answer).toBe(before);
});
