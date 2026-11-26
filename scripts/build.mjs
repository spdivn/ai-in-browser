import { build } from "esbuild";
import { cp, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });

await build({
  entryPoints: {
    hub: "host/src/hub.ts",
    "browser-mcp": "host/src/browser-mcp.ts",
    install: "host/src/install.ts",
    uninstall: "host/src/uninstall.ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outdir: "dist/host",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});

await build({
  entryPoints: {
    "service-worker": "extension/src/background/service-worker.ts",
    sidepanel: "extension/src/sidepanel/sidepanel.ts",
  },
  bundle: true,
  format: "esm",
  target: "chrome116",
  outdir: "dist/extension",
});

await cp("extension/static", "dist/extension", { recursive: true });
console.log("Build completata: dist/host, dist/extension");
