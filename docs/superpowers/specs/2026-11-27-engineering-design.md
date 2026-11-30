# Engineering: lint, end-to-end tests, releases — design

First of six improvement sub-projects: E (this), B reliability, D security, A new tools, C panel UX, F automation.

## Intent
Unit tests and a host smoke test exist, but no linter/formatter, a 16-step manual e2e checklist and no release artifacts. Add a safety net for the next sub-projects. CI on push/PR is out of scope.

## Approaches for e2e
1. **Chosen:** Playwright, Chromium with the unpacked extension in a throwaway profile, panel driven as `sidepanel.html` in its own window, fake `copilot --acp`. Covers panel → SW → hub → fake Copilot → browser-mcp → page.
2. Puppeteer, same layout: weaker runner/auto-waiting.
3. MCP-only, no UI: skips panel and cards.

## 1. Lint and format
- ESLint flat config + `typescript-eslint` `recommendedTypeChecked`, correctness rules only (`no-floating-promises`, `no-misused-promises`, `await-thenable`, `no-unnecessary-condition`, `no-unused-vars`); style off.
- Prettier: double quotes, semicolons, `printWidth: 160`, trailing commas `all`; `eslint-config-prettier`.
- Scripts `lint`, `format`, `format:check`. Ignore `dist/`, `.smoke/`, `node_modules/`, `package-lock.json`, `test/fixtures/`.
- Reformat-only commit, then a commit fixing lint errors.

## 2. E2E tests (`e2e/`, `npm run test:e2e` = build + `playwright test`)
- **Fixture**: temp HOME with `.config/chromium/` and `.copilot/`; run `dist/host/install.js` with that HOME/COPILOT_HOME; set `copilotPath` in `~/.copilot-in-browser/config.json` to `e2e/fake-copilot.mjs`; serve `test/fixtures/` with `node:http`; `launchPersistentContext` with `--load-extension=dist/extension`, `env.HOME`, headless; open `chrome-extension://<ID>/sidepanel.html` in a separate window (via `chrome.windows.create` from the SW) so the panel's "active tab" is the page under test; teardown cleans up.
- **Fake Copilot** (`e2e/fake-copilot.mjs`, ACP NDJSON JSON-RPC): `initialize`, `session/new` (model `fake-model`), `session/set_model`, `session/cancel`; connects to `copilot-in-browser` from `$COPILOT_HOME/mcp-config.json` with the MCP SDK client; prompt text = JSON array of `{tool, args, as?}` steps (`"$name"` refs resolve from earlier `browser_find` steps); emits `tool_call`/`tool_call_update`, then `agent_message_chunk` `RESULT <json>`; non-JSON prompts echoed; unknown methods `-32601`.
- **Scenarios**: ask-mode (cards, Consenti → "Inviato: Ivan", Nega → error), read-mode, auto-mode ("Consenti sempre" → allowlist, no card next time), protected page, screenshot without overlay, devtools (viewport 402, console, network), terminal (test MCP client → card in panel), background tabs (active tab unchanged).
- Manual only: chat resume, themes, real-model images, debugger bar.

## 3. Releases
- `scripts/sync-version.mjs` copies `package.json` version into `extension/static/manifest.json`; npm `version` lifecycle script (+ `git add` manifest).
- `.github/workflows/release.yml` on tags `v*` (ubuntu, Node from `.nvmrc`, `contents: write`): tag == both versions; `npm ci`, typecheck, lint, format:check, test, smoke, playwright install chromium, test:e2e; build; zip `dist/` → `copilot-in-browser-vX.Y.Z.zip`, `dist/extension/` → `…-extension.zip`; `gh release create --generate-notes`.
- README: "Install from a release" + release procedure (`npm version …`, `git push --follow-tags`); CLAUDE.md commands updated.

## Error handling / testing
- Fixture fails with `hub.log` attached if installer fails or panel not "Pronto" in 15 s.
- Unit tests (Vitest): `test/fake-copilot.test.ts` (protocol over pipes), `test/sync-version.test.ts`.

## Non-goals
CI on push/PR, Web Store, Windows/macOS e2e, Firefox.
