# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Chromium extension (MV3), published as "AI Pilot for GitHub Copilot CLI" (`PRODUCT_NAME`; not affiliated with GitHub, say so wherever the name appears in Store texts), that puts GitHub Copilot CLI in a side panel and exposes `browser_*` tools over MCP, both to that panel and to `copilot` run from a terminal. See `README.md` for installation, user-facing behaviour, the tool list and the manual end-to-end checklist.

## Commands

```bash
npm test                                        # all unit tests (Vitest, node environment)
npx vitest run test/debugger.test.ts            # one file
npx vitest run test/debugger.test.ts -t "held"  # tests matching a name
npm run typecheck                               # tsc --noEmit (the build does not type-check)
npm run lint                                    # ESLint, correctness rules only
npm run format                                  # Prettier (format:check to only check)
npm run test:e2e                                # build + Playwright e2e with a fake Copilot (e2e/), throwaway profile
npm run build                                   # esbuild bundles into dist/host and dist/extension
npm run smoke                                   # build + host integration test in a throwaway HOME (.smoke/)
npm run doctor                                  # build + check the host installed in the real profile (read-only)
npm run package                                 # build + release/ artifacts: zips, Store zip (no "key"), npm package of the host
npm run store-assets                            # build + Store screenshots and promo tiles into store/assets (fake Copilot in demo mode)
npm run setup                                   # build + register the native host and MCP server in the real profile
npm run uninstall-host                          # undo setup
npm run suite -- export.json [name…]            # QA suites headless (real Copilot and browser)
```

`typescript` in devDependencies is the TS 6 compatibility package for typescript-eslint; `tsc` is TS 7 (`@typescript/native`). Releases: `npm version patch|minor|major` (syncs `extension/static/manifest.json`) then `git push --follow-tags`; `.github/workflows/release.yml` runs every check and publishes the zips. `npm run setup` writes into the user's real `~/.copilot-in-browser`, browser profiles and `~/.copilot/mcp-config.json`; use `npm run smoke` to verify installer changes. After a build, the extension must be reloaded in the browser, and a new chat session started to pick up tool changes.

## Architecture

Three processes, with the message types of every hop in `shared/protocol.ts`:

```
side panel <--port--> service worker <--Native Messaging--> hub (Node) <--ACP/stdio--> copilot --acp
                                                             ^ local socket + token
                                                           browser-mcp (MCP server, spawned by copilot)
```

- **Hub** (`host/src/hub.ts`, logic in `hub-core.ts`): started by Chrome. Runs the panel's Copilot session (`acp-session.ts`) and an IPC server (`ipc-server.ts`) for tool calls.
- **browser-mcp** (`host/src/browser-mcp.ts`): thin proxy that registers `TOOLS` and forwards each call to the hub. Executes nothing itself.
- **Service worker** (`extension/src/background/service-worker.ts`): the only place tools are authorized and executed, so panel and terminal calls follow the same rules. Flow: validate, resolve target tab, `permissions.decide()`, optional confirmation card, serialized execution with a re-check that the tab's host has not changed. Report every tool outcome through `activity()`: it updates the panels and appends to the activity log (never the arguments).
- The panel session is launched with Copilot's local tools disabled (`EXCLUDED_TOOLS` in `acp-session.ts`): it only has the browser tools. `/folder <path>` (handled by the panel, never sent to Copilot) stores `folder` and restarts the session: the hub resolves it (`host/src/folder.ts`), starts copilot with that cwd and turns on only `READ_TOOLS`, then reports it with a `folder` message (no path = refused). There is no other working-folder setting.

The service worker's death closes the native port, which ends the hub and copilot. The service worker reconnects to the host with `Backoff` (`background/backoff.ts`), and the panel resumes `currentChat` through `session/load`, limited by `RecoveryBudget` (`sidepanel/recovery.ts`). The hub sends `host.info` with its version before the first `status idle`.

Chrome caps host-to-extension messages at 1 MB (`native-send.ts` refuses larger ones).

## Adding or changing a browser tool

`shared/tools.ts` is the single source for names, schemas and kind (`read` or `action`; the kind drives permissions). Params are `string`, `number` or `array` of objects (`items`), turned into zod schemas by `host/src/mcp-helpers.ts`. A new tool also needs:

- a `case` in `executeTool` (`tool-executor.ts`);
- `describeAction` in `permissions.ts` if it is an action (the user approves what that text shows);
- `overlayView` in `overlay-labels.ts`;
- strings in both the English (base) and Italian dictionaries (`extension/src/i18n.ts` or the module dictionaries in `extension/src/locales/`);
- the tool count in `scripts/smoke.mjs` and `e2e/terminal.spec.ts`, and the table in `README.md`.

If the tool returns page-derived text, add it to `PAGE_TOOLS` in `untrusted.ts` (wraps it in `<page_content>`) and pass logs/URLs through `redactText` (`redact.ts`). Permission decisions also honour the user's excluded sites (`perm.blocklist`, `isExcluded`), which deny reads too.

## Constraints

- A QA verdict is shared by the panel and `host/src/run-suite-lib.ts` (`caseResult` in `sidepanel/qa-suite.ts`): any failed `browser_assert` fails the case. Its report must quote only the arguments, never page content, because it travels as a tool error (not wrapped by `untrusted.ts`).
- Every named function carries an English `/** … */` comment saying what it does: add one with each new function.
- Tabs held for a terminal session are released when its MCP connections are gone (`client.gone`, from `ipc-server.ts` through the hub); `browser-mcp.ts` closes its socket when stdin ends for that reason.
- The panel's copilot is spawned with `PANEL_ENV`, which its browser-mcp inherits and declares in the IPC `auth` message: `tool.call.panel` tells panel calls from terminal ones (recorded chat steps, terminal release).
- Files that leave the machine (HAR, bug report) also go through `redactPersonal`; what the model reads does not.
- Settings export (`sidepanel/settings-io.ts`) must carry every user-authored setting; the import dialog shows everything the file adds.

- Slash commands Copilot announces (`available_commands_update`) reach the panel as a `commands` message. The ones the panel must not offer or run are in `BLOCKED_COMMANDS` (`shared/commands.ts`); the hub refuses them even if typed.
- The robot logo is inline SVG in `sidepanel.html`, driven by `body[data-bot]` (`robot.ts`) and CSS; `paintIcon` in `icon.ts` draws the same robot on canvas for the toolbar icon and the `icon*.png` files, so change both together. New motion goes inside `@media (prefers-reduced-motion: no-preference)`, and idle animations must stop on their own (finite iterations).
- Functions in `page-scripts.ts` and `overlay-page.ts` are serialized by `chrome.scripting.executeScript({ func })`: no imports or module-scope references, all helpers live inside each function body.
- Content scripts are built as classic scripts. `selection-button.ts` is the only one in the manifest; `error-watch.ts` (page world) and `error-relay.ts` are registered at runtime by `background/error-badge.ts` while the `errorBadge` setting is on. `chrome.runtime.onMessage` in the worker serves them and the overlay's Stop button.
- The settings page (`settings.html`, `src/settings/`) and the panel only talk through `chrome.storage.local`. Do not reuse popover ids (`settings`, `history`) there: their CSS hides the element until opened, and text assertions still pass.
- `targets-page.ts` is serialized too.
- Copilot asks structured questions (`ask_user`) only because `acp-session.ts` declares `elicitation.form`; `elicitation/create` is parsed by `shared/questions.ts` and drawn by `sidepanel/question-card.ts`. Keep the two in step when adding field types.
- Refs `f<frameId>e<n>` point inside iframes (`frames.ts`). A tool that takes a ref must route it with `parseRef` (or refuse it with `topRef`); `resolveTarget` makes the frame's URL govern the permission.
- `tab-group.ts` gathers every tab a tool, attachment or the picker uses in the "AI Pilot" group: call `joinGroup` wherever a new path touches a tab.
- Functions in `picker-page.ts`, `audit-page.ts`, `qa-page.ts` and `record-page.ts` are serialized like the ones in `page-scripts.ts`. `executeScript` args cannot be `undefined` (pass `null`).
- `extension/src/background/debugger.ts` is the only user of `chrome.debugger`. A second attach to a tab fails, so go through `withDebugger` (one-off) or `hold` (viewport, console, network; released by `releaseAll`).
- Tools work on background tabs. Do not activate or focus a tab (the screenshot fallback is the one exception, and it restores the previous tab).
- English is the base language, Italian a translation: every text shown to the user or returned to the model (tool errors included) goes through `t()` with both languages, never hardcoded. The extension uses `extension/src/i18n.ts` (`BASE_*` plus `locales/*.ts`; serialized page functions receive their texts as an argument); the host uses `host/src/i18n.ts`, whose language comes from the environment (`shared/lang.ts`) and, in the hub, from the panel's `lang` message. The UI follows the saved `lang`, else the browser's language (Italian only for Italian browsers).
- The extension ID is pinned by `key` in `extension/static/manifest.json` (`DEV_EXTENSION_ID`); the Store build has no key and its ID goes in `STORE_EXTENSION_ID` (`shared/constants.ts`). `allowed_origins` lists both plus any `--extension-id`.
- The host is registered as `HOST_NAME` (`dev.spdivn.ai_pilot`); install and uninstall also remove `LEGACY_HOST_NAMES`. Internal identifiers (`~/.copilot-in-browser`, MCP server `copilot-in-browser`, the backup `APP` id) keep the old name for compatibility.
- `browser_evaluate` is refused by `decide()` unless the user turned on the `scripts` setting (off by default, not exported by `settings-io.ts`); the e2e `panel` fixture turns it on. Store texts (`store/listing.md`, `store/PRIVACY.md`) describe this: keep them in step with permissions and data handling.
- Each hub listens on the shared `hub.sock` (terminal copilot, newest hub wins) and on its own `hub-<pid>.sock`, passed to its panel's copilot through `SOCKET_ENV`, so with several browsers each panel drives its own.
