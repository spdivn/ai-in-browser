import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { HOST_NAME, MCP_SERVER_NAME } from "../../shared/constants";
import { t } from "./i18n";
import { WINDOWS_REGISTRY_KEYS, launcherScript, manifestDirs } from "./install-lib";
import { LineDecoder, encodeLine } from "./ndjson";
import { appDir, configPath, logPath, socketPath, tokenPath } from "./paths";

export type Level = "ok" | "warn" | "fail";
export interface Check {
  level: Level;
  text: string;
}

export type HubProbe = "running" | "down" | { authError: string };

export interface DoctorEnv {
  home: string;
  copilotHome: string;
  platform: NodeJS.Platform;
  user: string;
  /** Folder of this build's host scripts (dist/host). */
  distDir: string;
  nodeVersion: string;
  /** IDs that allowed_origins must contain. */
  extensionIds: string[];
  exec(cmd: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; out: string }>;
  probeHub(socket: string, token: string): Promise<HubProbe>;
}

/** The advice to run the installer again, in the current language. */
const reinstall = () => t("doctor.reinstall");
/** Parses a JSON file; throws when missing or malformed. */
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf8"));
/** Whether a value is a plain JSON object. */
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The node and script paths a launcher written by `launcherScript` runs. */
export function parseLauncher(platform: NodeJS.Platform, content: string): { node: string; script: string } | undefined {
  if (platform === "win32") {
    const m = /^"([^"]+)" "([^"]+)" %\*/m.exec(content);
    return m ? { node: m[1]!.replace(/%%/g, "%"), script: m[2]!.replace(/%%/g, "%") } : undefined;
  }
  const q = `'((?:[^']|'\\\\'')*)'`;
  const m = new RegExp(`^exec ${q} ${q} "\\$@"`, "m").exec(content);
  /** Undoes the shell quoting of a path written in the launcher. */
  const unq = (s: string) => s.replace(/'\\''/g, "'");
  return m ? { node: unq(m[1]!), script: unq(m[2]!) } : undefined;
}

/** Problems with a native messaging manifest, empty when it is valid. */
function manifestProblems(file: string, launcherPath: string, extensionIds: string[]): string[] {
  if (!fs.existsSync(file)) return [t("doctor.manifestMissing")];
  let m: unknown;
  try {
    m = readJson(file);
  } catch {
    return [t("doctor.manifestBadJson")];
  }
  if (!isObject(m)) return [t("doctor.manifestInvalid")];
  const problems: string[] = [];
  if (m.path !== launcherPath) problems.push(t("doctor.manifestPath", { path: String(m.path) }));
  const origins = Array.isArray(m.allowed_origins) ? m.allowed_origins : [];
  for (const id of extensionIds) if (!origins.includes(`chrome-extension://${id}/`)) problems.push(t("doctor.originMissing", { id }));
  return problems;
}

/** Checks that the browsers can find the native host: its manifest files, or registry keys on Windows. */
async function nativeHostChecks(env: DoctorEnv, launcherPath: string): Promise<Check[]> {
  const checks: Check[] = [];
  let valid = 0;
  if (env.platform === "win32") {
    for (const key of WINDOWS_REGISTRY_KEYS) {
      const r = await env.exec("reg", ["query", key, "/ve"], 10_000);
      const file = r.ok ? /REG_SZ\s+(.+)$/m.exec(r.out)?.[1]?.trim() : undefined;
      const problems = file ? manifestProblems(file, launcherPath, env.extensionIds) : [t("doctor.registryMissing")];
      if (problems.length === 0) valid++;
      checks.push(
        problems.length ? { level: "warn", text: `${key}: ${problems.join(", ")}` } : { level: "ok", text: t("doctor.hostRegistered", { where: key }) },
      );
    }
  } else {
    for (const { dir, requires } of manifestDirs(env.platform, env.home)) {
      if (!fs.existsSync(requires)) continue;
      const file = path.join(dir, `${HOST_NAME}.json`);
      const problems = manifestProblems(file, launcherPath, env.extensionIds);
      if (problems.length === 0) valid++;
      checks.push(
        problems.length ? { level: "warn", text: `${file}: ${problems.join(", ")}` } : { level: "ok", text: t("doctor.hostRegistered", { where: file }) },
      );
    }
  }
  if (valid === 0) checks.push({ level: "fail", text: t("doctor.noBrowser", { reinstall: reinstall() }) });
  else if (checks.some((c) => c.level === "warn")) checks.push({ level: "warn", text: t("doctor.fixBrowsers", { reinstall: reinstall() }) });
  return checks;
}

/** Checks that the launcher script exists and points to a Node and a hub that are still there. */
function launcherChecks(env: DoctorEnv, launcherPath: string): Check[] {
  if (!fs.existsSync(launcherPath)) return [{ level: "fail", text: t("doctor.launcherMissing", { path: launcherPath, reinstall: reinstall() }) }];
  const parsed = parseLauncher(env.platform, fs.readFileSync(launcherPath, "utf8"));
  if (!parsed) return [{ level: "fail", text: t("doctor.launcherUnknown", { path: launcherPath, reinstall: reinstall() }) }];
  const checks: Check[] = [];
  if (!fs.existsSync(parsed.node)) checks.push({ level: "fail", text: t("doctor.launcherNode", { path: parsed.node, reinstall: reinstall() }) });
  if (!fs.existsSync(parsed.script)) checks.push({ level: "fail", text: t("doctor.launcherScript", { path: parsed.script, reinstall: reinstall() }) });
  else if (![env.distDir, path.join(appDir(env.home), "host")].some((d) => path.resolve(parsed.script) === path.resolve(d, "hub.js")))
    checks.push({ level: "warn", text: t("doctor.otherFolder", { dir: path.dirname(parsed.script), reinstall: reinstall() }) });
  if (checks.length === 0) checks.push({ level: "ok", text: `Launcher: ${launcherPath}` });
  return checks;
}

/** Checks that Copilot's MCP configuration contains our server with valid paths. */
function mcpChecks(env: DoctorEnv): Check[] {
  const file = path.join(env.copilotHome, "mcp-config.json");
  let cfg: unknown;
  try {
    cfg = readJson(file);
  } catch (e) {
    return [{ level: "fail", text: t("doctor.unreadable", { file, error: (e as Error).message, reinstall: reinstall() }) }];
  }
  const entry = isObject(cfg) && isObject(cfg.mcpServers) ? cfg.mcpServers[MCP_SERVER_NAME] : undefined;
  if (!isObject(entry)) return [{ level: "fail", text: t("doctor.mcpMissing", { file, server: MCP_SERVER_NAME, reinstall: reinstall() }) }];
  const missing = [entry.command, Array.isArray(entry.args) ? entry.args[0] : undefined].filter((p) => typeof p !== "string" || !fs.existsSync(p));
  if (missing.length) return [{ level: "fail", text: t("doctor.mcpBadPaths", { file, paths: missing.map(String).join(", "), reinstall: reinstall() }) }];
  return [{ level: "ok", text: t("doctor.mcpOk", { file }) }];
}

/** Last `count` error lines of the hub log. */
export function recentErrors(log: string, count = 3): string[] {
  return log
    .split("\n")
    .filter((l) => /^\[[^\]]+\] (fatal|[\w ]*error)\b/.test(l))
    .slice(-count);
}

/** Runs every installation check and returns the findings in order. */
export async function runChecks(env: DoctorEnv): Promise<Check[]> {
  const checks: Check[] = [];
  const major = Number(/^v?(\d+)/.exec(env.nodeVersion)?.[1]);
  checks.push(major >= 20 ? { level: "ok", text: `Node ${env.nodeVersion}` } : { level: "fail", text: t("doctor.nodeOld", { version: env.nodeVersion }) });

  const dir = appDir(env.home);
  if (!fs.existsSync(dir)) {
    checks.push({ level: "fail", text: t("doctor.noAppDir", { dir, reinstall: reinstall() }) });
    return checks;
  }
  checks.push({ level: "ok", text: t("doctor.appDir", { dir }) });

  let copilotPath: unknown;
  let configOk = true;
  try {
    copilotPath = (readJson(configPath(env.home)) as { copilotPath?: unknown }).copilotPath;
  } catch (e) {
    configOk = false;
    checks.push({ level: "fail", text: t("doctor.unreadable", { file: "config.json", error: (e as Error).message, reinstall: reinstall() }) });
  }
  if (typeof copilotPath === "string") {
    if (!fs.existsSync(copilotPath)) {
      checks.push({ level: "fail", text: t("doctor.copilotMissing", { path: copilotPath, reinstall: reinstall() }) });
    } else {
      const r = await env.exec(copilotPath, ["--version"], 10_000);
      const version = r.out.trim().split("\n")[0];
      checks.push(
        r.ok
          ? { level: "ok", text: `Copilot CLI: ${copilotPath}${version ? ` (${version})` : ""}` }
          : { level: "fail", text: t("doctor.copilotBroken", { path: copilotPath }) },
      );
    }
  } else if (configOk) {
    checks.push({ level: "fail", text: t("doctor.noCopilotPath", { reinstall: reinstall() }) });
  }

  const tokenFile = tokenPath(env.home);
  let token = "";
  try {
    token = fs.readFileSync(tokenFile, "utf8").trim();
  } catch {
    // Reported below.
  }
  if (!token) {
    checks.push({ level: "fail", text: t("doctor.noToken", { file: tokenFile, reinstall: reinstall() }) });
  } else if (env.platform !== "win32" && (fs.statSync(tokenFile).mode & 0o777) !== 0o600) {
    checks.push({ level: "warn", text: t("doctor.tokenReadable", { file: tokenFile }) });
  } else {
    checks.push({ level: "ok", text: t("doctor.tokenOk") });
  }

  const launcherPath = path.join(dir, launcherScript(env.platform, "node", "hub.js").fileName);
  checks.push(...launcherChecks(env, launcherPath));
  checks.push(...(await nativeHostChecks(env, launcherPath)));
  checks.push(...mcpChecks(env));

  if (token) {
    const hub = await env.probeHub(socketPath(env.platform, env.home, env.user), token);
    if (hub === "running") checks.push({ level: "ok", text: t("doctor.hubRunning") });
    else if (hub === "down") checks.push({ level: "warn", text: t("doctor.hubDown") });
    else checks.push({ level: "fail", text: t("doctor.hubRefuses", { error: hub.authError, reinstall: reinstall() }) });
  }

  let log = "";
  try {
    log = fs.readFileSync(logPath(env.home), "utf8");
  } catch {
    // No log yet.
  }
  const errors = recentErrors(log);
  if (errors.length) checks.push({ level: "warn", text: t("doctor.recentErrors", { file: logPath(env.home), lines: errors.join("\n    ") }) });
  return checks;
}

/** Connects to the hub socket and authenticates, as browser-mcp does. */
export function probeHub(socket: string, token: string, timeoutMs = 3000): Promise<HubProbe> {
  return new Promise((resolve) => {
    const sock = net.createConnection(socket);
    const decoder = new LineDecoder();
    /** Ends the probe once: clears the timer, closes the socket and reports the outcome. */
    const done = (r: HubProbe) => {
      clearTimeout(timer);
      sock.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => done("down"), timeoutMs);
    sock.on("error", () => done("down"));
    sock.on("close", () => done("down"));
    sock.on("connect", () => sock.write(encodeLine({ type: "auth", token })));
    sock.on("data", (chunk) => {
      for (const line of decoder.push(chunk)) {
        let msg: unknown;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (isObject(msg) && msg.type === "auth.ok") return done("running");
        if (isObject(msg) && msg.type === "auth.error") return done({ authError: String(msg.message) });
      }
    });
  });
}

/** One line per finding, with its mark. */
export function formatChecks(checks: Check[]): string {
  const icon = { ok: "✔", warn: "⚠", fail: "✖" } as const;
  return checks.map((c) => `${icon[c.level]} ${c.text}`).join("\n");
}
