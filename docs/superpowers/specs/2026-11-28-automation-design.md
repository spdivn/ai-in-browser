# Sub-project F: automation

Scope chosen autonomously (the user is not available for questions). Goal: reuse frequent requests with one word, and see afterwards what Copilot did in the browser.

## Saved prompts

- Settings → **Prompt salvati** (Saved prompts): a name (letters, digits, `_`, `-`, up to 30 characters) and a text. They are listed with **Rimuovi**. Saving an existing name replaces its text. Stored in `chrome.storage.local` (`savedPrompts`), at most 50.
- In the composer, `/name` sends the saved text. Text after the name is appended after an empty line (`/riassunto in inglese` → saved text + `\n\nin inglese`). An unknown `/name` is sent as typed.
- While the input is `/` followed by part of a name, a list of matching prompts shows above the input. Clicking one, or pressing **Tab**, completes the first match as `/name `.
- The prompt history (↑) keeps what was typed, not the expanded text.

## Activity log

- The service worker appends every finished browser tool call to `activityLog` in `chrome.storage.local`: time, tool name, site host (when known) and outcome (`done`, `denied`, `error`, with the error or denial reason). It covers both panel and terminal calls. Arguments are not stored, because typed text may be private. It keeps the last 200 entries; writes are serialized in the worker.
- Settings → **Registro attività** (Activity log): newest first, `HH:MM ✔/⛔/✖ tool · host — reason`, with **Svuota** (Clear). It updates live.

## Testing

- Unit: slash expansion and matching, name validation, log append and cap; panel: saving/removing a prompt, `/name` expansion on submit, Tab completion, log rendering and clearing.
- e2e: a tool call shows up in the log; a saved prompt expands when sent (the fake Copilot echoes it).

## Out of scope

Scheduled/recurring prompts (they would run browser actions with nobody watching), and import/export of prompts.
