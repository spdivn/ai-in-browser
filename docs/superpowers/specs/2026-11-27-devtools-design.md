# Devtools tools: design

## Intent
The 13 original tools only navigate, read text, click and take viewport screenshots. Design QA and debugging also need measurements (spacing, font sizes, positions), fixed widths such as 1440 or 402, full page screenshots, console and network.

## Approaches
1. Targeted inspection tools only: safer, but every new need requires a new tool.
2. Free JavaScript plus viewport emulation: covers measurements and most other cases.
3. **Chosen:** 2 plus console and network. The debugger stays attached longer.

## Design
- `browser_evaluate`, `browser_set_viewport` (actions), `browser_console`, `browser_network` (reads); `browser_screenshot` gains `area: full`.
- `extension/src/background/debugger.ts` is the only user of `chrome.debugger`. Held sessions are released when the answer ends, when the hub disconnects, or after 5 idle minutes.
- `browser_evaluate` follows the same permission rules as clicks; the confirmation card shows the whole script.

## Non-goals
Request/response headers and bodies, hover, file upload.
