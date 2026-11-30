#!/usr/bin/env node
// Entry point of the npm package (`npx copilot-in-browser-host [install|uninstall|doctor]`):
// runs the sibling script, so each keeps reading its own process.argv.
const COMMANDS = ["install", "uninstall", "doctor"];
const [command = "install", ...rest] = process.argv.slice(2);

if (!COMMANDS.includes(command)) {
  console.error(`Uso: npx copilot-in-browser-host [${COMMANDS.join("|")}] [--extension-id <ID>]…`);
  process.exit(1);
}
// The package lives in the npx cache, which can be wiped: install copies the host into ~/.copilot-in-browser.
process.argv = [process.argv[0]!, process.argv[1]!, ...rest, ...(command === "install" ? ["--copy"] : [])];
// A computed path, so that esbuild leaves the import to the built sibling instead of bundling it.
await import(new URL(`./${command}.js`, import.meta.url).href);
