# Sub-project C: panel UX

Scope chosen autonomously (the user is not available for questions). Goal: answers that read well and are easy to reuse, and faster ways to bring page content into the chat.

## Richer markdown (`markdown.ts`)

Still DOM-built and XSS-safe. Outside code fences, lines are grouped into blocks:

- `#`/`##` → `h3`, `###`… → `h4`;
- `-`/`*`/`+` items → `ul`; `1.`/`1)` items → `ol` (with `start` when it is not 1). Blank lines inside a list do not end it;
- `>` lines → one `blockquote`;
- other lines keep today's behaviour (text with `<br>`).

Inline: `*italic*` and `_italic_` (not inside words such as `snake_case`) become `em`.

## Copy

- Each answer shows a **Copia** (Copy) button (visible on hover or focus). It copies the answer's markdown source, without the hidden title marker.
- Each code block has its own **Copia** button that copies the code only.
- After copying, the label reads **Copiato** (Copied) for 1.5 s.

## Prompt history

- **↑** in the composer, with the caret at the start, recalls the previous prompt; **↓** with the caret at the end moves forward, and past the newest restores the draft.
- The last 50 prompts are kept in `chrome.storage.local` (`promptHistory`); consecutive duplicates are skipped.

## Selection to chat, keyboard shortcut

- Context menu on selected text: **Chiedi a Copilot sulla selezione** (Ask Copilot about the selection). It opens the side panel and inserts the selection as a `>` quote at the top of the composer, followed by an empty line, with the caret after it. With no panel connected yet, the service worker keeps the text and delivers it when the panel connects. The menu title follows the language setting. New permission: `contextMenus`.
- Shortcut **Alt+Shift+C** (`_execute_action`) opens the side panel. It can be changed in `chrome://extensions/shortcuts`.

## Testing

- Unit: markdown blocks and italics (and that the existing cases are unchanged); copy buttons call `navigator.clipboard.writeText` with the right text; ↑/↓ history; `composer.insert` fills the composer.
- e2e: the copy button of an answer is there; a `composer.insert` sent by the service worker lands in the composer.

## Out of scope

Chat export, message editing/regeneration, tables in markdown, the activity log (it belongs to F).
