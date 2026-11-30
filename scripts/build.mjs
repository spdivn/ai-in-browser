import { build } from "esbuild";
import { cp, readFile, rm } from "node:fs/promises";

const { version } = JSON.parse(await readFile("package.json", "utf8"));
const define = { __APP_VERSION__: JSON.stringify(version) };

await rm("dist", { recursive: true, force: true });

await build({
  entryPoints: {
    hub: "host/src/hub.ts",
    "browser-mcp": "host/src/browser-mcp.ts",
    install: "host/src/install.ts",
    uninstall: "host/src/uninstall.ts",
    doctor: "host/src/doctor.ts",
    "run-suite": "host/src/run-suite.ts",
    cli: "host/src/cli.ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outdir: "dist/host",
  define,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

await build({
  entryPoints: {
    "service-worker": "extension/src/background/service-worker.ts",
    sidepanel: "extension/src/sidepanel/sidepanel.ts",
    settings: "extension/src/settings/settings.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome116",
  outdir: "dist/extension",
  define,
});

// Content scripts are classic scripts, not modules.
await build({
  entryPoints: {
    "selection-button": "extension/src/content/selection-button.ts",
    "error-watch": "extension/src/content/error-watch.ts",
    "error-relay": "extension/src/content/error-relay.ts",
  },
  bundle: true,
  format: "iife",
  target: "chrome116",
  outdir: "dist/extension",
  define,
});

await cp("extension/static", "dist/extension", { recursive: true });
// Injected on demand by browser_audit with full 'true'; its license travels with it.
await cp("node_modules/axe-core/axe.min.js", "dist/extension/axe.min.js");
await cp("node_modules/axe-core/LICENSE", "dist/extension/axe.LICENSE.txt");
console.log("Build completata: dist/host, dist/extension");
