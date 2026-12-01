// Builds the release artifacts in release/ (run after `npm run build`; needs the `zip` command):
//   copilot-in-browser-vX.Y.Z.zip            host/ + extension/ (unpacked install, ID pinned by the manifest key)
//   copilot-in-browser-vX.Y.Z-extension.zip  the extension folder only
//   copilot-in-browser-vX.Y.Z-store.zip      the extension for the Chrome Web Store (no "key": the Store assigns the ID)
//   copilot-in-browser-vX.Y.Z-host.zip       host/ only, for users who installed the extension from the Store
//   ai-pilot-host-X.Y.Z.tgz        npm package (`npx ai-pilot-host`); publish with `npm publish release/npm`
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "dist");
const out = path.join(root, "release");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const name = `copilot-in-browser-v${version}`;

if (!fs.existsSync(path.join(dist, "host", "cli.js"))) {
  console.error("package.mjs: run `npm run build` first.");
  process.exit(1);
}
try {
  execFileSync("zip", ["-v"], { stdio: "ignore" });
} catch {
  console.error("package.mjs: serve il comando `zip`.");
  process.exit(1);
}

/** Copies the host bundles into `dir` with a package.json, so that Node loads them as ES modules wherever they are unpacked. */
function writeHost(dir, pkg = { type: "module" }) {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(path.join(dist, "host"))) {
    if (f.endsWith(".js")) fs.copyFileSync(path.join(dist, "host", f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
}

/** Zips the given entries of `cwd` into release/<file>. */
function zip(file, cwd, entries) {
  execFileSync("zip", ["-qr", path.join(out, file), ...entries], { cwd });
}

fs.rmSync(out, { recursive: true, force: true });
const staging = path.join(out, "staging");

// Unpacked release: host/ + extension/.
writeHost(path.join(staging, "full", "host"));
fs.cpSync(path.join(dist, "extension"), path.join(staging, "full", "extension"), { recursive: true });
zip(`${name}.zip`, path.join(staging, "full"), ["host", "extension"]);
zip(`${name}-extension.zip`, path.join(staging, "full", "extension"), ["."]);
zip(`${name}-host.zip`, path.join(staging, "full"), ["host"]);

// Store upload: the manifest must not carry "key".
const store = path.join(staging, "store");
fs.cpSync(path.join(dist, "extension"), store, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(store, "manifest.json"), "utf8"));
delete manifest.key;
fs.writeFileSync(path.join(store, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
zip(`${name}-store.zip`, store, ["."]);

// npm package: `npx ai-pilot-host` runs cli.js, which installs a copy in ~/.copilot-in-browser/host.
const npmDir = path.join(out, "npm");
writeHost(npmDir, {
  name: "ai-pilot-host",
  version,
  description: "Native host and MCP server of AI Pilot, the browser extension for GitHub Copilot CLI (not affiliated with GitHub)",
  type: "module",
  bin: { "ai-pilot-host": "cli.js" },
  engines: { node: ">=20" },
  repository: { type: "git", url: "git+https://github.com/spdivn/copilot-in-browser.git" },
});
fs.writeFileSync(
  path.join(npmDir, "README.md"),
  "# ai-pilot-host\n\nNative host of [AI Pilot](https://github.com/spdivn/copilot-in-browser), the browser extension for GitHub Copilot CLI. Not affiliated with, or endorsed by, GitHub or Microsoft.\n\n" +
    "```bash\nnpx ai-pilot-host            # install (or update)\nnpx ai-pilot-host doctor     # check the installation\nnpx ai-pilot-host uninstall  # remove it\n```\n\n" +
    "Requires Node 20+ and GitHub Copilot CLI in the PATH.\n",
);
execFileSync("npm", ["pack", "--silent", "--pack-destination", out], { cwd: npmDir, stdio: ["ignore", "ignore", "inherit"] });

fs.rmSync(staging, { recursive: true, force: true });
console.log(
  "Pacchetti in release/:\n  " +
    fs
      .readdirSync(out)
      .filter((f) => f !== "npm")
      .join("\n  "),
);
