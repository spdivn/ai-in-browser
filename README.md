# AI Pilot for GitHub Copilot CLI

> **AI Pilot is an independent project, not affiliated with, endorsed by or sponsored by GitHub, Inc. or Microsoft.** GitHub and Copilot are trademarks of their respective owners, used here only to say which software the extension works with.

A Chromium extension (Chrome, Edge, Brave, Chromium) that brings **GitHub Copilot CLI** into a side panel and lets it read and control your browser tabs — even when you use `copilot` from the terminal.

```
Side panel + service worker ──Native Messaging──► hub (Node) ──► copilot --acp   (side panel chat)
                                                   ▲ local socket + token
             copilot (terminal) / copilot --acp ──► browser-mcp (MCP server "copilot-in-browser")
```

The hub is started by Chrome through Native Messaging when the extension loads and stays alive as long as Chrome is open: it serves the `browser_*` tools both to the side panel chat and to `copilot` launched from the terminal.

> The repository, the `~/.copilot-in-browser` folder and the MCP server `copilot-in-browser` keep the project's former name ("Copilot in Browser"), so existing installs and Copilot configurations keep working. Since the rename, the native host is registered as `dev.spdivn.ai_pilot`: re-running the installer removes the old `com.github.copilot_in_browser` registration.

> Everything is in English, with an Italian translation: the panel, the settings, the pages' overlays, the tool results and errors Copilot reads, the QA report and the host's messages. The extension follows the browser language (Italian for Italian browsers, English otherwise) until you pick one in Settings → General → Language; the hub then uses the same language, and the host's command-line tools follow the system locale (`LANG`). This README quotes the English texts.

## Requirements

- **Node.js ≥ 20**. The installer writes the absolute path of the `node` you run it with (e.g. the nvm one) into the launcher and the MCP config, because Chrome starts the host with a minimal `PATH`. **If you switch (or remove) your Node version, re-run the installer.**
- **GitHub Copilot CLI** installed, on your `PATH` and authenticated (`copilot login`). The installer saves the path of the `copilot` it finds on the `PATH`.
- **Chrome / Chromium / Edge / Brave ≥ 116**, on Linux, macOS or Windows.

## Installation

### From the Chrome Web Store

A Store extension cannot install programs, so the native host is installed separately, once per computer (Node ≥ 20 and Copilot CLI required). Download `ai-pilot-vX.Y.Z-host.zip` from the [Releases](https://github.com/spdivn/copilot-in-browser/releases) page, unzip it in a permanent folder and run:
```bash
node host/install.js     # install or update
node host/doctor.js      # check
node host/uninstall.js   # remove
```
The host accepts both the development ID and the Store ID (`STORE_EXTENSION_ID` in `shared/constants.ts`, to be filled in once the Store assigns it); other IDs can be added with `--extension-id <ID>` (repeatable). Without the host, the panel shows these instructions with a **Retry now** button.

### From a release

1. Download `ai-pilot-vX.Y.Z.zip` from the [Releases](https://github.com/spdivn/copilot-in-browser/releases) page and unzip it in a permanent folder (the installer records absolute paths).
2. Register the native host and the MCP server:
   ```bash
   node ai-pilot-vX.Y.Z/host/install.js
   ```
3. Continue from step 2 below, selecting the `ai-pilot-vX.Y.Z/extension` folder in **Load unpacked**.

To update, unzip the new release, re-run its `host/install.js` and load its `extension` folder. The release also contains `…-extension.zip` (the extension folder only).

### From source

1. From the project folder, a single command:
   ```bash
   npm install
   npm run setup        # builds dist/ and registers the native host + MCP server
   ```
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`), enable **Developer mode**, click **Load unpacked** and select the `dist/extension` folder.
3. Click the extension icon: the side panel opens and the status turns to **Ready**. If the browser was already open with the extension loaded, reload it.

You don't need to copy the ID: `manifest.json` contains a public key (`"key"`) that pins the ID to `cdlghmlokolpmlichmfgbddfbbhjomkf` on any machine and folder, and the installer always allows it (plus the Store ID, when set). For another ID (e.g. the key was removed), add it with `npm run setup -- --extension-id <ID>`; the option can be repeated (`install-host` remains as an alias).

Re-run `npm run setup` if you change Node version or move the project folder (paths in `dist/host` are absolute).

### What the installer writes

| Path | Content |
|---|---|
| `~/.copilot-in-browser/` (mode `0700`) | app folder |
| `~/.copilot-in-browser/token` (`0600`) | random token for hub ↔ browser-mcp IPC (created only if missing) |
| `~/.copilot-in-browser/config.json` | `{ "copilotPath": "…", "path": "…" }`: path of `copilot` and the `PATH` of the terminal you ran setup from (needed by Copilot hooks and MCP servers, e.g. commands in `~/.local/bin`). **If you change your `PATH`, re-run setup.** |
| `~/.copilot-in-browser/hub.sh` (Windows: `hub.bat`) | launcher that pins the current `node` and runs `dist/host/hub.js` (with npx: `~/.copilot-in-browser/host/hub.js`) |
| `~/.copilot-in-browser/host/` | only with npx (`--copy`): copy of the host scripts |
| Native Messaging manifest `dev.spdivn.ai_pilot.json` | see below; `allowed_origins` contains only the extension's IDs (development, Store, `--extension-id`) |
| `$COPILOT_HOME/mcp-config.json` (default `~/.copilot/mcp-config.json`) | adds/updates the `copilot-in-browser` server (`node dist/host/browser-mcp.js`, `tools: ["*"]`) keeping the other servers; if the file is not valid JSON the installer stops without touching anything |

Native Messaging manifests are written **only for browsers whose profile folder exists**:

- **Linux**: `~/.config/{google-chrome,chromium,microsoft-edge,BraveSoftware/Brave-Browser}/NativeMessagingHosts/` and, for snap Chromium, `~/snap/chromium/common/chromium/NativeMessagingHosts/` (if `~/snap/chromium` exists).
- **macOS**: `~/Library/Application Support/{Google/Chrome,Chromium,Microsoft Edge,BraveSoftware/Brave-Browser}/NativeMessagingHosts/`.
- **Windows**: the manifest goes into `%USERPROFILE%\.copilot-in-browser\` and is registered under `HKCU\Software\{Google\Chrome,Chromium,Microsoft\Edge,BraveSoftware\Brave-Browser}\NativeMessagingHosts\dev.spdivn.ai_pilot`.

If no browser is found the installer exits with an error listing the folders it checked. **Flatpak** browsers (`~/.var/app/…`) are not supported.

At runtime the hub also creates `~/.copilot-in-browser/hub.sock` (Unix socket `0600`; on Windows the named pipe `\\.\pipe\copilot-in-browser-<user>`), its private socket `hub-<pid>.sock` (pipe `…-<user>-<pid>`) and the log `~/.copilot-in-browser/hub.log`.

### Several browsers at once

One installation serves every Chromium browser and profile it registered (Chrome, Chromium, Edge, Brave): load the extension in each one. Each browser starts its own hub and Copilot session.
- **Side panel**: always drives the browser it is open in (its copilot talks to its hub's private socket).
- **Terminal `copilot`**: drives the browser whose hub started last (it takes over `hub.sock`). To switch, reload the extension in the browser you want (or restart it), then start a new `copilot` session.

## Usage

### Side panel
- Chat with Copilot (streaming markdown answers: headings, lists, quotes, bold/italic, code, links). **Enter** sends, **Shift+Enter** inserts a newline; **Stop** interrupts the answer (pending confirmation cards are denied and queued actions dropped), **New session** (`+`) starts a new chat.
- **Keys**: **Esc** stops the answer, **Alt+N** starts a new session.
- **Edit / Regenerate**: hovering a sent prompt puts it back in the input; the latest answer (or error) can be asked again.
- **Tables** in answers are rendered.
- **Tabs with `@`**: typing `@` lists the open web tabs (excluded sites are left out); the picked ones (up to 5) are attached to the prompt with their text.
- **Pick an element on the page**: the button next to the image one lets you click an element of the active page; it is attached above the composer as a removable chip that says what you picked (e.g. `⌖ Heading «…»`). Its selector, text and HTML (without typed values) go with the next message without being shown. **Esc** cancels.
- **Copy**: hovering an answer or a code block shows a button that copies its markdown source or just the code.
- **↑ / ↓** in the input (caret at the start / end) recall the last 50 sent prompts; going past the newest restores the draft.
- **Commands (`/`)**: typing `/` lists your saved prompts (badge "saved") and Copilot CLI's own commands and skills with their description, as in the terminal (`/usage`, `/context`, `/model ‹model›`, `/compact`, `/superpowers:brainstorming`…). Typing narrows the list (names that start with the text first, then names that contain it). **↑ / ↓** move, **Enter** or **Tab** complete, **Esc** closes it; Enter on a complete name sends it. Copilot's pickers only exist in its terminal UI, so the panel offers its own: after `/model ` the list shows the models (the one in use is marked) and picking one switches it without sending anything; commands whose hint lists alternatives (`/memory [on|off|show]`) list them the same way. `/rename`, `/session rename` and `/plan` wait for a text instead of failing without one, and renaming also renames the chat in the panel. The list floats over the chat. A command is sent alone, without the attached page or images. Commands that are risky or useless without local tools (`/allow-all`, `/autopilot`, `/permissions`, `/share`, `/mcp`, `/plugin`, `/cwd`, `/review`…) are hidden and refused if typed. The full list is `BLOCKED_COMMANDS` in `shared/commands.ts`.
- **Local folder (`/folder`)**: `/folder ~/projects/site` (absolute, `~/…` or relative to your home) restarts Copilot inside that folder and lets it read the files there with its read-only tools (`view`, `grep`, `glob`, `rg`); it still cannot write files or run commands, and reading outside the folder shows a permission card first (Copilot CLI only trusts the system temp folder on its own). The folder appears as a chip `📁 name ✕` above the input: clicking it, or `/folder off`, closes it; `/folder` alone says which one is open. The chat is kept across the restart. A path that does not exist (or is not a folder) is refused and forgotten. Project instructions, agents and settings of that folder (`.github/…`) apply too.
- **Shortcut**: **Alt+Shift+C** opens the side panel (change it in `chrome://extensions/shortcuts`).
- **Questions**: when Copilot needs information it can ask with a form (its `ask_user` tool): a card in the panel with one button per choice, or fields to fill in, plus **Skip** to decline. The question and your answer stay in the chat.
- **Selected text**: selecting text in a page, also inside a text field or inline editor (never a password field), shows two buttons next to it, **Add to prompt** (attach it to your next message, up to 5, as removable chips) and **Explain** (attach and ask right away). **Alt+Shift+S** attaches the current selection from the keyboard. It is sent marked as page content, not as instructions. The button can be turned off in the quick settings, and never shows on excluded sites. After an install or update it is put into the tabs already open.
- **Browser steps**: each answer lists what Copilot did in the browser in a collapsible block (never the typed text).
- **Save as prompt**: from the recent chats, your messages in the current chat become one saved prompt.
- **Code** blocks are highlighted by language. Saved prompts also appear on the welcome screen.
- **Context menu** (right-click): **Ask Copilot about the selection** quotes it at the top of the input; **Explain the selection with Copilot**, **Translate the selection with Copilot** and **Summarize this page with Copilot** send right away, unless you are already writing; **Ask Copilot about this link** puts the link in the input. Nothing is sent from excluded sites.
- **Notification**: if an answer ends while no panel is open, a system notification says so.
- **Robot**: the logo is an animated SVG robot that shows what Copilot is doing. It looks around and wiggles its antenna while thinking, moves its mouth while writing, smiles and hops when an answer is done, frowns on an error or when Copilot stops. At rest it only blinks a few times. While Copilot works on a panel prompt, the toolbar icon's eyes look around too.
- **Your turn**: while a confirmation or a question is open, the header, the robot and the page overlay say Copilot is waiting; confirmation cards count down the 60 seconds before the automatic denial. The composer border and a line above it show the permission mode. In the mode selector the arrows only move the focus: Space or Enter applies. The chat follows an answer only while you are at the bottom. Removing a chat, a saved prompt, a site or the log can be undone for a few seconds.
- **Browser tools only** (quick settings and General): the panel's Copilot restarts with an allowlist of this extension's tools, so none of your MCP servers, web access or files are available to it. The terminal is unaffected.
- **Plan mode and sessions**: a selector switches between Agent and Plan (autopilot is not offered); the history lists Copilot's own saved sessions, terminal ones included.
- **Confirmations** show a picture of the element when its tab is on screen, and answer to Alt+Y (allow) and Alt+X (deny). Click a step in the chat to outline its element again.
- **Export Playwright test** (history): the chat's successful browser steps as a spec (calls made from a terminal meanwhile are left out). Passwords are replaced by `process.env.TEST_PASSWORD`.
- **Context meter** above the input: tokens in context out of the model's window, as Copilot reports them; click it for `/context` or `/compact`.
- **Context window and agent** (quick settings): the standard or long context tier, and a custom agent from `~/.copilot/agents`, `.github/agents` of the open folder (`/folder`) or a plugin. Changing either restarts Copilot.
- **Compaction and cost**: from 80% of the context a button offers `/compact`; the meter's menu shows the tokens spent in the session and runs `/usage`.
- **Report a bug** (history): downloads a markdown file with URL, browser, the chat's recorded steps, console, network and a screenshot of the active tab (untick **Screenshots in reports** to leave it out). Emails, card numbers and IBANs are replaced; the screenshot is not redacted. Read it before sharing: it shows what is on the page and what was typed in the steps.
- **Open an issue**: after a bug report, a button asks Copilot to open it in the tracker your MCP servers reach (Jira, GitHub…). It sends the report without the screenshot, marked as untrusted, and is told to confirm with you first. Needs "browser tools only" off.
- **Reload and export HAR** (history): reloads the active tab and saves its requests as HAR 1.2. Text response bodies are included (up to 50,000 characters each, 5 MB in all). Secrets are redacted by name and known key formats by shape (GitHub, AWS, Google, Slack, `sk-`); emails, card numbers, IBANs and the values of HTML inputs are replaced.
- **Page errors on the icon** (General, off by default): a red count on the toolbar icon for uncaught errors, rejections, `console.error` calls and files that failed to load, on pages loaded after turning it on. While it is on, DevTools shows `error-watch.js` as the source of `console.error` lines.
- **Record my actions** (history): your own clicks, fields and key presses in the active tab become a Playwright spec. Passwords are not written. Actions inside iframes are recorded too (`page.frameLocator(…)`, or `page.frames().find(…)` by address without the query for frames of another origin). Excluded sites are not recorded, frames included.
- **QA suites** (Settings → Prompts): an optional starting page, opened before the first case under the usual permissions, and one case per line, `action => expected result`, optionally followed by checks the system runs itself: `?? text=…`, `?? gone=…`, `?? selector=…`, `?? url=…`, `?? noConsoleErrors`, `?? noFailedRequests`. A case with checks passes only if all of them do. Run it from the welcome screen or the history; Copilot judges each case and you can download the report. A `browser_assert` that fails makes the case fail whatever the answer says; the report marks how each outcome was decided: by the case's own checks, by an assertion on the page (`browser_assert`) or by the model's judgement. A pass is only as good as the assertions Copilot chose. For each failed case the report also lists the failed checks, with the console errors or failed requests found (emails, card numbers and IBANs replaced), and a screenshot of the page, which is **not** redacted: untick **Screenshots in reports** (history) to leave pictures out.
- **Project profiles** (Settings → General, applied from the quick settings): the open folder (`/folder`), agent, context tier, browser-only and allowed sites together. A profile never lifts an excluded site.
- **Animations**: menus, dialogs, confirmation cards, messages and suggestions fade and slide in and out, and theme changes cross-fade. With the system's **reduce motion** setting on, movement is off and only fades remain; the toolbar icon stays still.
- **Header**: shows the chat title (generated by Copilot with its first answer, 2–5 words) and, while it works, what it is doing ("Writing…", "Click…", …).
- **Model**: the selector above the input lists the models available in Copilot CLI; the choice is saved and applied to later sessions. Next to it, **Reasoning** sets the reasoning effort, for the models that offer one; it is saved too.
- **Current page**: attaches the active tab's URL, title and text to the prompt (as inline text). The welcome-screen suggestions ("Summarize this page", "Main links", "What can I do here?") attach it on their own when needed.
- **Images**: attach them with the image button, by pasting (Ctrl+V) or by dropping them onto the panel. Up to 5 per message, PNG/JPEG/GIF/WebP; large ones are scaled down (longest side 1568 px, JPEG), GIFs are sent as-is (max 5 MB).
- **Recent chats** (clock icon): the last 50 chats, with search; 📌 pins one (listed first, never dropped), ✎ renames it, ✕ removes it from the list. **Export chat** saves the current one as markdown. Clicking a chat resumes the Copilot session (`session/load`) and replays its history in the panel. In resumed chats the attached page text is hidden and images too large to replay show as a placeholder.
- **Settings** (gear icon): **quick settings** (color scheme and theme, selection button, debug mode) and **All settings**, which opens the settings page with the tabs General, Permissions, Prompts, Appearance and Log:
  - sites allowed in Auto mode: add them with the input field or remove them;
  - **Excluded sites**: Copilot can neither read nor act on them, in any mode, from the panel or the terminal. They show as `(excluded site)` in `browser_tabs_list`. Adding a site to one list removes it from the other;
  - **Appearance**: system / light / dark scheme, color theme (Purple, Ocean, Emerald, Sunset, Pink, Graphite, or two custom colors) and **High contrast (WCAG AAA)**. The toolbar icon follows the theme;
  - **Debug mode**: shows the technical steps in the chat (Copilot tool calls and `browser_*` tools), hidden otherwise;
  - **Saved prompts**: a name and a text (up to 50; saving an existing name replaces it). Typing `/name` in the input sends the saved text, and text after the name is appended below it (`/summary in Italian`). They appear in the `/` command menu; a saved prompt wins over a Copilot command with the same name. `{{url}}`, `{{title}}`, `{{selection}}` and `{{date}}` in its text are filled when it is sent;
  - **Instructions that always apply** / **Instructions per site**: added once per session to your prompts, everywhere or while the active tab is on that site (subdomains included);
  - **Settings, suites and profiles to a file** (export / import): saved prompts, instructions, site lists, theme, language, QA suites and project profiles as JSON; items with the same name are replaced. The permission mode is never imported, a site excluded here stays excluded, and nothing changes until you confirm the card, which shows every prompt, instruction, site, suite case and profile the file adds;
  - **Activity log** (Log tab, **Actions taken by Copilot**): the last 200 `browser_*` calls, from the panel and from the terminal, with time, site and outcome (✔ done, ⛔ denied, ✖ error, with the reason). Arguments (typed text, scripts) are not stored. It can show only failures and denials, and be exported as JSON. **Clear** empties it.
- The side panel chat has **no local tools**: Copilot's shell (bash and PowerShell), file read/write, search, sub-agents and skills are disabled with `--excluded-tools`. The only exception is a folder opened with `/folder`, which turns on the read-only file tools (`view`, `grep`, `glob`, `rg`) for that session. The MCP servers configured in your Copilot CLI (and its web tools) stay available, and when one of their tools asks for permission the card shows the arguments it would receive; any permission request from Copilot for them shows up as a card with the options it offers.
- Settings, mode, theme, model, recent chats, sent prompts (for ↑), saved prompts, custom instructions and the activity log are stored in `chrome.storage.local`.
- **Automatic recovery**: if the host stops (browser service worker restarted, hub crashed) the extension reconnects by itself (retries after 1, 2, 4… up to 20 s; **Retry now** retries at once). If the hub or Copilot dies, the panel resumes the current chat (`session/load`) and says "Session restored after an interruption."; if that chat can no longer be resumed it starts a new session. At most 3 automatic restarts in 2 minutes, then the error stays visible. Pending confirmation cards and tool activity are not restored.
- **Version warning**: if the installed host comes from another version than the extension, a line under the header asks to re-run the installer and reload the extension.

### The "AI Pilot" tab group
Every tab Copilot opens or works on (tools from the panel or the terminal, attached pages, picked elements) is moved into a tab group named **AI Pilot**, one per window, without being brought to the front. Pinned tabs and windows without tab groups are left alone.

### Permissions (selector at the top)
- **🔒 Read**: Copilot can only read tabs, pages and screenshots; actions are refused.
- **✋ Ask** (default): every action (click, typing, navigation, keys, scroll, opening/closing tabs) shows an **Allow / Deny** card. Without an answer within 60 s the action is denied.
- **⚡ Auto**: actions run without confirmation on allowlisted sites (subdomains included); elsewhere the card also offers **Always allow on this site**, which adds the domain.
- **⚠️ All**: every action, `browser_evaluate` included, runs **without confirmation on any site**. Choosing it opens a warning (it can submit forms, make purchases, delete data or run scripts, and a malicious page can exploit it) with **Turn on** / **Cancel**; while it is on, a red line under the header says so and its **Turn off** button returns to Ask. It also applies to `copilot` from the terminal.
- Always blocked, in every mode: `chrome://`, `chrome-extension://`, `chrome-untrusted://`, `edge://`, `brave://`, `devtools://`, `view-source:` pages and the Chrome Web Store ("Protected page" error). `browser_navigate`/`browser_tab_new` only accept `http(s)` URLs (plus `about:blank`).
- Cards also offer **Allow for this answer**: further actions on that host run without cards until the panel's answer ends or the mode changes. It is not offered for `browser_evaluate`, nor for terminal calls while no panel answer is running (a terminal call made during one does use the grant).
- If the tab changes domain between confirmation and execution, the action is cancelled.
- `browser_evaluate` is **off until the user turns it on** (Settings → Permissions → **Let Copilot run scripts in pages**, storage key `scripts`): while off it is refused in every mode, All included. Once on, it asks for confirmation in every mode except All (also in Auto and on allowlisted sites), and its card has no "Always allow on this site". The setting is not part of the settings export.
- Excluded sites (Settings) are refused for reads too ("Site excluded by the user"). A tab on an excluded site cannot be navigated away either (open a new tab instead), and calls waiting to run are checked again against the page the tab is on by then.

### The 38 tools (MCP server `copilot-in-browser`)

| Tool | Kind | What it does |
|---|---|---|
| `browser_tabs_list` | read | lists tabs (id, title, URL); `*` marks the target tab |
| `browser_tab_select` | read | makes a tab the target without bringing it to the front |
| `browser_get_page_text` | read | title, URL and visible text (max 20,000 characters per call; `offset` reads the rest) |
| `browser_get_links` | read | link texts and URLs (max 200, with `filter`) |
| `browser_get_tables` | read | the page's tables as markdown |
| `browser_read_page` | read | simplified accessibility tree with `[e12]` refs for interactive elements (passwords masked) |
| `browser_find` | read | finds elements by visible text or CSS selector, returns their refs |
| `browser_assert` | read | checks text/selector (or `state: gone`), URL, console errors (the browser's own `favicon.ico` request aside) and failed requests, and reports pass or fail; a failed assertion fails the QA suite case |
| `browser_wait_for` | read | waits (polling every 250 ms, default 10 s, max 30 s) until a text and/or a visible CSS selector appears, or with `state: gone` disappears |
| `browser_screenshot` | read | JPEG of the visible area, or of the whole page (`area: full`, height capped at 8000 image px; if only an inner container scrolls, the viewport is temporarily grown around the largest one), without overlay; `ref` captures one element |
| `browser_console` | read | console messages, uncaught exceptions, browser log entries and dialogs (`filter`) |
| `browser_network` | read | requests (method, status, type, URL; no headers or bodies), recorded from the first console/network/viewport call on (`filter`) |
| `browser_request` | action | headers, sent body, response body and timing of one request; secrets redacted |
| `browser_mock` | action | answers or blocks requests matching a pattern until the answer ends |
| `browser_accessibility` | read | the accessibility tree Chrome gives to screen readers |
| `browser_styles` | read | box model and computed styles of an element |
| `browser_storage` | action | localStorage, sessionStorage or cookies; secret and cookie values hidden |
| `browser_upload` | action | puts a file written by Copilot into a file input; never reads the computer's files |
| `browser_request_file` | action | asks you to choose a file for a file input, in every permission mode; Copilot never sees its path or content |
| `browser_downloads` | read | name, state, size and URL of the downloads the tab's site started during the chat (needs the `downloads` permission) |
| `browser_visual_diff` | read | saves a baseline screenshot per site and compares against it, with the changed pixels in red |
| `browser_audit` | read | common accessibility and markup defects (missing alt, labels, accessible names, broken images, duplicate ids, heading order, missing lang/title/viewport), each with a CSS selector; contrast over solid backgrounds; `full: "true"` runs [axe-core](https://github.com/dequelabs/axe-core) instead (WCAG rules with impact and help link); top page only, no keyboard checks |
| `browser_performance` | read | current page load: TTFB, DOMContentLoaded, load, FCP, LCP, CLS, long tasks, DOM size, bytes, slowest and heaviest resources |
| `browser_responsive` | action | screenshots, saves or compares the tab at several widths (default 375, 768, 1440, at most 5), then restores the viewport |
| `browser_emulate` | action | emulates color scheme, reduced motion, print media, `offline` / `slow-3g` / `fast-3g` network and a slower CPU until the answer ends; each call replaces the previous emulation, none resets it |
| `browser_evaluate` | action | runs JavaScript in the page and returns the result (max 10 s, 20,000 characters) |
| `browser_set_viewport` | action | emulates a viewport size (e.g. 1440 or 402; mobile below 768) until the answer ends; no width resets it |
| `browser_navigate` | action | goes to a URL, or `back` / `forward` / `reload` |
| `browser_drag` | action | drags a ref onto another (pointer events and HTML5 drag and drop) |
| `browser_dialog` | action | sets how the next `alert`/`confirm`/`prompt` dialogs are answered (call it before the action that opens them) |
| `browser_click` | action | clicks a ref (`button`: left, double, right); if the click loads another page it waits for it and says so (the old refs are stale) |
| `browser_hover` | action | moves the mouse over a ref as trusted input (hover menus, tooltips) |
| `browser_type` | action | sets the value of an input/textarea or picks a `<select>` option; in `contenteditable` editors (Teams, CKEditor, ProseMirror…) it types as trusted input and checks the text actually landed |
| `browser_fill_form` | action | fills up to 20 fields in order like `browser_type`, with a single confirmation card listing every value; stops at the first failure |
| `browser_press_key` | action | presses a letter, digit, Enter, Tab, Escape, Backspace, arrows, PageUp/Down, Home or End as trusted input, with optional `modifiers` |
| `browser_scroll` | action | scrolls up/down/left/right, to the top or bottom, or brings a ref into view |
| `browser_tab_new` | action | opens a background tab with a URL and makes it the target |
| `browser_tab_close` | action | closes a tab by id |

**Iframes and shadow DOM**: open shadow roots are read like the rest of the page. `browser_read_page` and `browser_find` also list the elements inside iframes (up to 20), with refs like `f3e12`; excluded and protected frames are left out. `browser_click`, `browser_type`, `browser_fill_form` and `browser_scroll` work on them, and permissions follow the **frame's** site (its card and the allowlist name that host); the page around it must not be excluded. Hover, drag, double and right click, element screenshots, `browser_get_page_text`, `browser_wait_for`, links and tables stay on the top page, and a call cannot mix refs of different frames.

A click or key that opens a new tab says so; the new tab joins the "AI Pilot" group, and the target does not change.

While a confirmation card is waiting, the element it is about is outlined in orange on the page, and the card names it as the page does (`«Place order» (e12)`; that name is chosen by the page). The pill at the top of the page has a **Stop** button: it cancels the answer, denies pending cards, drops queued actions and refuses new calls (terminal ones included) for 10 s. An action already running finishes first. The button is absent while real mouse input is sent (hover, drag, double and right click), so it cannot catch that click.

While Copilot acts on a page, a purple border and the "Copilot is working here" pill with the action label appear; actions on an element (click, typing) also show an animated cursor on it, while reading, scrolling and navigation only show the label. The overlay disappears when the answer ends or after 15 s of inactivity. On the tab you are looking at, the cursor glides from where it was along a slight arc (longer trips take longer), presses before a click, follows drags, and the page scrolls smoothly to what is off screen. Text is typed progressively (about 28 characters a second, never more than 2.5 s per field; number and date inputs are set at once), and `browser_fill_form` moves the cursor field by field. In rich editors typing stops if the focus moves elsewhere. On background tabs, or with reduce motion, there is no animation and no waiting.

`browser_set_viewport`, `browser_emulate`, `browser_console`, `browser_network` and `browser_dialog` keep `chrome.debugger` attached (the yellow bar stays and the emulated viewport lasts) until the answer ends or, from the terminal, until that `copilot` session ends (5 idle minutes at most). Closing the bar ends the session.

`browser_press_key`, `browser_hover` and `browser_type` on `contenteditable` editors use `chrome.debugger`: Chrome shows the yellow "… started debugging this browser" bar. This is expected; the debug session stays open for a minute after the last such call, so that consecutive calls do not make the bar appear and disappear (moving the page), then it is closed. Only the browser can hide the bar: start it with `--silent-debugger-extension-api`. If DevTools is already attached to the tab, `browser_type` falls back to DOM editing.

Chrome lets the extension answer only dialogs opened while it was watching, hence `browser_dialog` comes first; a dialog already open on other tabs must be closed by hand. A page that does not answer within 15 s (for example blocked by an `alert`/`confirm` dialog) makes the tool fail with "The page is not responding" instead of hanging.

Each session has its own target tab: the side panel and every terminal `copilot` never move each other's. A terminal session stays on the tab its first call landed on (or the one it selected) until it ends: switching tab yourself does not move it, `browser_tab_select` does. The panel stays on a tab until the answer ends, then follows the active tab again, unless it selected one (a new chat drops the selection).

The agent works on tabs in the background: `browser_tab_new` and `browser_tab_select` never change the tab you are looking at. `browser_screenshot` on a background tab also uses `chrome.debugger` (`Page.captureScreenshot`); only if that fails does it briefly activate the tab and then switch back to the one you were on.

### From the terminal
With the browser open and the extension active, `copilot` sees the `browser_*` tools through `~/.copilot/mcp-config.json`:

```bash
copilot                                    # interactive: "read the page open in the browser and summarize it"
copilot -p "Use browser_tabs_list and tell me the titles of the open tabs" --allow-tool copilot-in-browser
```

Action confirmations follow the mode selected in the side panel. If the side panel is closed, a badge on the icon and a system notification appear; the card is shown when you open the panel. If the browser is not open the tools reply "Browser not connected: …".

### QA suites from the terminal
Export the settings, then:

```bash
npm run suite -- copilot-settings.json [suite name…] [--out reports] [--model name] [--no-screenshot]
```

Each case is one `copilot -p` call (all in one session) that can use only this extension's tools; a markdown report and a JUnit `.xml` file per suite are written, and the exit code is 0 when everything passed, 1 when a case failed, 2 when it could not run. It drives your open browser, so permissions apply: use **Auto** with the site allowed, or approve the cards. Every case spends premium requests.

## Development

```bash
npm test               # unit tests (Vitest)
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint (typescript-eslint, correctness rules only)
npm run format         # Prettier (format:check only checks)
npm run build          # dist/host + dist/extension
npm run smoke          # build + host smoke test (see below)
npm run test:e2e       # build + Playwright end-to-end tests (see below)
npm run doctor         # build + check the installed host (see Troubleshooting)
```

`typescript` in `devDependencies` is the TypeScript 6 compatibility package (typescript-eslint needs its compiler API); `tsc` and `npm run typecheck` use TypeScript 7 from `@typescript/native`.

### Host smoke test
`npm run smoke` (Linux/macOS) **does not touch your profile**: it runs the installer with `HOME` and `COPILOT_HOME` pointed at `.smoke/home` (git-ignored) and checks the manifest, launcher, token and `mcp-config.json` merge, and that `doctor` finds no errors; then it checks that `browser-mcp` exposes 38 tools and replies "Browser not connected" without a hub; finally it starts the hub through the launcher (as Chrome does) with a fake extension on the Native Messaging channel and checks that an MCP call reaches the extension and comes back; last, it runs the uninstaller and checks that everything is removed except the other MCP servers.

```bash
npm run build && node scripts/smoke.mjs --prompt
```
adds a real prompt to `copilot --acp` (requires `copilot login`; authentication uses your `COPILOT_HOME`, without modifying its `mcp-config.json`). Expected: `status starting`, `status ready`, `session.update … agent_message_chunk` lines, `prompt.done end_turn`.

### End-to-end tests
`npm run test:e2e` builds, then starts Playwright's Chromium with the extension in a throwaway profile and `HOME` (your profile is not touched). A fake `copilot --acp` (`e2e/fake-copilot.mjs`) replaces the model: the prompt typed in the panel is a JSON list of tool calls, which it runs through the real `browser-mcp` and hub. The tests cover the three modes and the confirmation cards, protected pages, screenshots without the overlay, viewport/console/network, background tabs, saved prompts, the `/` command menu, a call from the terminal and the automatic recovery after killing the hub or Copilot. Once: `npx playwright install chromium`. `HEADED=1` shows the browser; failures keep a trace and `hub.log` in `test-results/`.

### Manual end-to-end check
Steps 3–5, 9, 10, 14–15, the tools of 22 (and the copy, prompt recall and menu registration of 20, and 21) are also covered by `npm run test:e2e`; the others (real model, images, chat history, themes, debugger bar, notifications) are manual only.

1. `npm run setup`, reload the extension, open the side panel: status **Ready**.
2. Serve the fixture: `python3 -m http.server 8765 -d test/fixtures` (or `npx --yes http-server test/fixtures -p 8765`) and open `http://localhost:8765/form.html`.
3. **Ask** mode: "Fill the Nome field with 'Ivan' and submit the form" (the fixture's labels are Italian: Nome = name, Invia = send). Expected: confirmation cards for `browser_type` and `browser_click`; after **Allow** the page shows "Inviato: Ivan". Meanwhile: purple border + "Copilot is working here" pill, purple cursor on the Nome field ("Typing") and then on "Invia" ("Click", with a ripple); when the answer ends the overlay disappears. The chat gets a title in the header.
4. **Read** mode: same request → Copilot reports that the action is disabled; the page does not change.
5. **Auto** mode: on the first action choose **Always allow on this site** → `localhost` appears in Settings; the next request does not ask for confirmation.
6. **Current page** + "What is this page about?" → answer based on the fixture.
7. Paste a screenshot (Ctrl+V) + "What do you see?" → the thumbnail shows in the composer and in the message; the answer describes the image.
8. "Press Tab in the page" → yellow debug bar (closed a minute later), focus moves.
9. Open `chrome://settings` and ask to read it → "Protected page" error.
10. `browser_screenshot` ("take a screenshot of the page") → the image does not contain the overlay.
11. **Recent chats**: open an earlier chat → history is replayed and the conversation continues.
12. Settings: change theme, scheme and high contrast → panel and toolbar icon update; enable **Debug mode** → tool calls appear in the chat.
13. Terminal: `copilot -p "Use browser_tabs_list and tell me the titles of the open tabs" --allow-tool copilot-in-browser` → correct list.
14. "Set the viewport to 402 and tell me the width and font size of the Nome field" → confirmation cards (the script is shown in full, also in Auto mode); yellow debug bar until the answer ends, then the page returns to its size.
15. "Take a full page screenshot", "Log an error with console.error and read the console", "Reload and list the network requests" → each returns what was asked.
16. Close the side panel, ask for a click from the terminal in Ask mode → badge + notification; reopening the panel the card is there.
17. Settings → **Excluded sites**: add `localhost`, ask "What is this page about?" → "Site excluded by the user"; the tab list shows `(excluded site)`.
18. "Open the menu and wait for its items, then fill Nome and Messaggio" on a page with a hover menu → `browser_hover` opens the menu, `browser_wait_for` finds the items, `browser_fill_form` shows one card with both values.
19. Turn on **Let Copilot run scripts in pages**, choose **⚠️ All** → warning dialog; **Cancel** keeps the previous mode, **Turn on** shows the red line; actions and scripts run without cards; **Turn off** returns to Ask.
20. Select text on a page, right-click → **Ask Copilot about the selection** → the panel opens with the quote in the input; **Alt+Shift+C** opens the panel; **Copy** on an answer and on a code block; **↑** recalls the last prompt.
21. Settings → **Saved prompts**: save `summary` = "Summarize this page"; type `/su`, press Tab, Enter → the saved text is sent. After a few actions, **Activity log** lists them with their outcome.
22. On `http://localhost:8765/qa.html`: "Audit this page and measure its performance" → missing alt, unlabelled field and broken image are listed. "Show it in dark mode and offline" → one card, yellow debug bar; when the answer ends the page returns to normal. With an Opus or Sonnet model, change **Reasoning** and send a prompt.
23. Type `/` → Copilot's commands are listed with a description and `/allow-all` is not among them. Type `/us`, Enter, Enter → `/usage` answers with the session usage. Typing `/allow-all on` by hand → "Command not available in the panel".
24. Send a prompt → the robot in the header looks around, moves its mouth while the answer streams, and smiles at the end; the toolbar icon's eyes move until the answer ends. Turn on the system's reduce-motion setting → the panel and icon stop moving.

### Releases
```bash
npm version patch      # or minor / major: bumps package.json and manifest.json, commits and tags vX.Y.Z
git push --follow-tags
```
The tag starts `.github/workflows/release.yml`: it checks that the tag matches both versions, runs typecheck, lint, format check, unit, smoke and e2e tests, then publishes a GitHub release with `ai-pilot-vX.Y.Z.zip` (`host/` + `extension/`) and `ai-pilot-vX.Y.Z-extension.zip`. Versions must be numeric (`x.y.z`): Chrome refuses others.

`npm run package` builds every artifact in `release/` (needs `zip`): the two zips above, `…-host.zip` (host only), `…-store.zip` (the extension without `"key"`, to upload to the Chrome Web Store) and `ai-pilot-host-X.Y.Z.tgz`; publish the npm package with `npm publish release/npm`. After the first Store upload, put the assigned ID in `STORE_EXTENSION_ID` (`shared/constants.ts`), so the host accepts it. The Store review will ask why `nativeMessaging`, `debugger` and `<all_urls>` are needed.

### Chrome Web Store material
`store/` holds what the Store submission needs: `PRIVACY.md` (privacy policy, IT and EN, to publish at a public URL), `listing.md` (descriptions, single-purpose statement, permission justifications, remote-code answer, data-usage answers, reviewer instructions) and the images. `npm run store-assets` regenerates the images into `store/assets/{it,en}/` (five 1280×800 screenshots and the 440×280 / 1400×560 promo tiles): it drives the built extension in Chromium with the fake Copilot in demo mode (`FAKE_COPILOT_DEMO`) on the sample page `store/demo/shop.html`.

## Troubleshooting

Start with `npm run doctor` (from a release: `node host/doctor.js`). It checks Node, `config.json` and `copilot --version`, the token, the launcher, the Native Messaging manifests of each installed browser (path and extension ID), the `mcp-config.json` entry and whether the hub answers on its socket, and shows the last errors in `hub.log`. Each line is ✔, ⚠ or ✖ with the fix; the exit code is 1 if any check fails. `hub.log` is rotated at 1 MiB (the previous one is kept as `hub.log.1`).

- **"Native host not available (Specified native messaging host not found)"**: installer not run, wrong ID or browser not detected (check the installer output: it lists the folders where it wrote the manifest). Re-run the installer (`node host/install.js` from a release, or `npm run setup`) and reload the extension.
- **"Native host has exited" / the hub dies immediately**: usually the `node` pinned in the launcher no longer exists (nvm version removed) or `dist/` was deleted/moved. Re-run the installer. Details in `~/.copilot-in-browser/hub.log`.
- **"Copilot CLI not found"**: `copilot` was moved or reinstalled elsewhere; re-run the installer (it saves the path in `config.json`).
- **"Copilot is not signed in"**: run `copilot login` in the terminal, then **New session**.
- **"Browser not connected" from the terminal**: the browser is not open, the extension is disabled or the host doesn't start (see above). With several profiles/browsers running, only the most recently started hub serves the terminal (the newest one takes the socket).
- **"Missing token"**: `~/.copilot-in-browser/token` is missing; re-run the installer.
- **"…mcp-config.json is not valid JSON"**: fix or remove the file and re-run the installer.
- **No model selector**: it appears only when Copilot CLI reports the available models; update Copilot CLI if it stays hidden.
- **Snap Chromium**: the manifest is written, but snap confinement may prevent starting the launcher in `~/.copilot-in-browser`; if the hub doesn't start use non-snap Chrome/Chromium.
- **"Protected page"**: intended behaviour for internal browser pages and the Web Store.

## Uninstall

1. Remove the extension from `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
2. From the project folder:
   ```bash
   npm run uninstall-host
   ```
   (from a release: `node ai-pilot-vX.Y.Z/host/uninstall.js`)
   It removes the Native Messaging manifests (Windows: the `HKCU` registry keys), the `~/.copilot-in-browser/` folder (token, config, launcher, socket, log) and the `copilot-in-browser` entry from `$COPILOT_HOME/mcp-config.json` (default `~/.copilot/mcp-config.json`), keeping the other MCP servers. If that file is not valid JSON it is left untouched and the script tells you to remove the entry by hand.
3. Restart the browser to stop a hub that is still running.

## Security notes

- Only the extension with the listed ID (`allowed_origins`) can start the native host.
- The hub socket/pipe accepts commands only from clients presenting the token in `~/.copilot-in-browser/token` (folder `0700`, file and socket `0600`); unauthenticated connections are closed after 5 s. Any process of your user that can read the token can however control the browser: it is the same trust boundary as Copilot CLI.
- The side panel session runs `copilot --acp --allow-tool copilot-in-browser --excluded-tools bash powershell view create edit apply_patch grep glob …`: Copilot does not ask its own confirmations for the browser tools because the extension enforces them (mode + allowlist + protected pages), and it has no built-in access to the local machine's shell, files or sub-agents (except read-only access to a folder you open with `/folder`). Your own MCP servers are still loaded, and one of them may offer such access: their calls go through Copilot's permission cards (unless you saved an approval for them in Copilot). `copilot` launched from the terminal has none of these restrictions.
- With **page errors on the icon** on, a small script also runs in every page's own world; it reports that something failed, never what; it wraps `console.error` to count the calls. A page can fake it, which only changes the count.
- A HAR file or a bug report may still hold personal data (names, addresses, phone numbers) that no pattern recognises: read it before sharing.
- The selection button is a content script on every web page. It only sends what you click on, ignores clicks made up by scripts, and the text is marked as page content.
- The element picker, `{{selection}}`, attached tabs and selections put page content into **your** prompt, marked and quoted but not in a `<page_content>` wrapper. A picked element's HTML is not shown before sending: on a page you do not trust, prefer asking Copilot to read it.
- The extension has `host_permissions: <all_urls>` and the `debugger` permission: content of open pages (and attached images) can end up in the model's context. Use **Read** or **Ask** on sensitive sites and remember that page text can contain malicious instructions (prompt injection): read the confirmation cards before allowing.
- Page-derived results (`browser_audit`, `browser_performance`, `browser_get_page_text`, `browser_get_links`, `browser_get_tables`, `browser_read_page`, `browser_find`, `browser_console`, `browser_network`, `browser_evaluate`, `browser_tabs_list`) are wrapped in `<page_content>…</page_content>` with a note telling the model it is untrusted data, not instructions. This reduces prompt injection; it does not prevent it.
- `browser_evaluate` can read and send anything the page itself can (cookies not marked HttpOnly, storage, requests to other origins), so it is off by default and, once on, asks for confirmation in every mode except All.
- `browser_console`, `browser_network`, `browser_audit`, `browser_performance`, `browser_get_links` and the URLs of tabs and pages redact likely secrets: query/fragment parameters such as `token`, `key`, `secret`, `password`, `code`, `session`, `auth`, JWTs, `Bearer` tokens and known key formats. Other data in log messages can still reach the model.
- Values of password, card (number, CVV, expiry, IBAN) and one-time-code fields are masked in `browser_read_page` and in `browser_type` errors, but `browser_get_page_text` and screenshots show whatever is visible on the page. Use **Excluded sites** for sites the model must never see.
