# Reliability (sub-project B) — design

## Intent

Today a crash anywhere in the chain leaves the user with a dead panel and a lost conversation:

- When the native host (hub) exits, the service worker reconnects only when a side panel connects again. Terminal access (browser-mcp) stays broken until then, and the panel shows a banner with no way to retry.
- When `copilot --acp` exits, the panel shows "Sessione terminata" and the user must press **Nuova sessione**, losing the chat.
- When the service worker restarts, its native port closes, so the hub and copilot exit too. The panel then starts a brand-new session.
- `hub.log` grows without limit.
- After updating the extension (a new release folder) without re-running the installer, the hub still runs from the old folder, with no warning.
- When something does not work there is no single command that checks the installation.

## Decisions

- Copilot can replay a session (`session/load`, already used by **Chat recenti**). Resuming the current chat after any crash restores the transcript, so the service worker's history is **not** persisted in `chrome.storage.session`. Tool activity lines and pending cards from before the crash are not restored.
- Tool robustness (navigation during actions, stale refs) belongs to sub-project A.

## 1. Automatic hub reconnect

- New pure module `extension/src/background/backoff.ts`: `Backoff` with `next(): number` (1 s, 2 s, 4 s … capped at 20 s, below the 30 s service-worker idle limit, so the timer fires before Chrome can stop the worker), `reset()`, and `connected(now)` / `disconnected(now)`, which reset the delay when the connection lived at least 10 s.
- `service-worker.ts`: on native port disconnect, schedule `connectHub()` after `backoff.next()`. An immediate failure (host not installed) disconnects at once and simply schedules the next try. A panel connect, or the panel's new `hub.retry` message, cancels the timer, resets the backoff and connects now.
- Panel: the host banner gets a **Riprova ora** button (sends `hub.retry`). The status shows "Riconnessione all'host…" while a retry is scheduled. The banner text mentions both `npm run setup` and the release `host/install.js`.

## 2. Automatic session recovery

- New pure helper `extension/src/sidepanel/recovery.ts`: `RecoveryBudget` allows at most 3 automatic restarts in 2 minutes (`take(now): boolean`).
- Panel, on hub `status`:
  - `idle` (a new hub) or `exited` (copilot died): if the budget allows, `startSession(currentChat)`. With a `currentChat`, this resumes and copilot replays the chat. Without one, it starts a new session. A notice "Sessione ripristinata dopo un'interruzione" is added after the replay, when the status becomes `ready`.
  - Budget exhausted: keep today's behaviour (status shows the error, **Nuova sessione** is needed).
  - An automatic resume that fails (`error`, e.g. the chat no longer exists): the panel starts a new session right away, if the budget allows. It does not retry the same resume.
- Service worker: on panel connect, send `session.info` **before** the last status, so a panel opened after a crash knows the chat to resume.
- Only one panel starts the session: the service worker already ignores a `session.start` while one is starting.

## 3. Log rotation

- New `host/src/log.ts`: `appendLog(file, line, maxBytes = 1 MiB)`. When the file would exceed `maxBytes`, it renames it to `hub.log.1` (replacing the old one), then appends. Errors are swallowed, as today. `hub.ts` uses it and logs its PID at start (`hub started pid=…`).

## 4. Extension ↔ host version check

- `scripts/build.mjs` defines `__APP_VERSION__` (from `package.json`) for both bundles. `shared/version.ts` exports `APP_VERSION` (`"dev"` when not defined, e.g. in Vitest).
- New hub message `{ type: "host.info"; version: string }`, sent right before the first `status idle`.
- The service worker compares it with `chrome.runtime.getManifest().version` when `status idle` arrives (a host that sent no `host.info` is older). On mismatch it stores and broadcasts `{ type: "host.mismatch"; host: string | null; ext: string }`, replays it on panel connect, and clears it when the hub disconnects.
- Panel: a non-blocking warning line under the header: "Host versione X, estensione Y: riesegui l'installer (npm run setup, oppure node host/install.js della release) e ricarica l'estensione." It is separate from the disconnect banner.

## 5. `npm run doctor`

- New `host/src/doctor-lib.ts` (pure checks over an injected environment: home, COPILOT_HOME, platform, dist folder, extension ID, `exec`, `connectHub`) and entry `host/src/doctor.ts` → `dist/host/doctor.js`. npm script `doctor` = build + run. From a release: `node host/doctor.js`.
- Each check prints `✔`, `⚠` or `✖` with a fix hint in Italian. Exit code 1 if any `✖`. Checks:
  1. Node ≥ 20.
  2. `~/.copilot-in-browser` exists (else: run the installer).
  3. `config.json` parses; `copilotPath` exists; `copilot --version` answers within 10 s.
  4. Token present; on Unix mode `0600` (`⚠` otherwise).
  5. Launcher present; the `node` and `hub.js` paths it contains exist. `⚠` if `hub.js` is not this folder's (registered from another folder).
  6. Native Messaging manifests, for each browser whose profile exists (Linux/macOS): present, `path` points to the launcher, `allowed_origins` contains the extension ID. `✖` if none is valid. On Windows: `reg query` of the keys.
  7. `mcp-config.json`: `copilot-in-browser` entry present, `command` and `args[0]` exist.
  8. Hub: socket connect plus auth. `✔` running, `⚠` not running (open the browser).
  9. `hub.log`: the last 3 `fatal`/`error` lines, if any (`⚠`).
- `scripts/smoke.mjs` runs the doctor after the installer and expects exit 0. The fake Copilot answers `--version`.

## Testing

- Unit (Vitest):
  - `Backoff`, `RecoveryBudget`, `appendLog` (temp dir), `doctor-lib` (temp home built by the test: healthy, missing manifest, wrong origin, missing copilot, hub up/down);
  - hub sends `host.info` before `status idle`;
  - panel auto-resumes `currentChat` on `exited`/`idle` and stops after the budget;
  - the **Riprova ora** button sends `hub.retry`;
  - the version warning is shown.
- e2e: the fake Copilot supports `session/load` (replays the user prompt) and `--version`. New `e2e/recovery.spec.ts`:
  - killing the hub (PID from `hub.log`) → the panel is **Pronto** again without user action and the earlier prompt is shown again;
  - killing copilot (PID from the fake's own pid file) → same.
- README: troubleshooting points to `npm run doctor`; describes automatic recovery. CLAUDE.md: the `doctor` command.

## Non-goals

Persisting the service-worker history, restoring cards and tool activity after a crash, tool-level retries, Windows e2e.
