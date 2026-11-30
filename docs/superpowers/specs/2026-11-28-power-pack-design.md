# Sub-project G: power pack

Scope chosen autonomously (the user gave a blanket go-ahead). Goal: fill the gaps in what Copilot can do in a page, and in what the user can do with the panel.

## A. Browser tools

- `browser_get_page_text`: `offset` reads the rest of long pages; the result says where to continue.
- `browser_get_links` (read, optional `filter`): link texts and URLs of the page.
- `browser_get_tables` (read): the page's tables as markdown.
- `browser_click`: `button` = `left` (default), `double`, `right`; the last two use trusted CDP mouse events.
- `browser_drag` (action): drags one ref onto another, with pointer events and HTML5 drag and drop.
- `browser_press_key`: `modifiers` (`Control+Shift`…); letters and digits are accepted as keys.
- `browser_scroll`: also `top`, `bottom`, `left`, `right`.
- `browser_screenshot`: `ref` captures one element.
- `browser_console`, `browser_network`: `filter` keeps the lines containing a text.
- `browser_dialog` (action): accepts or dismisses an open `alert`/`confirm`/`prompt`.

Page-derived results are wrapped as untrusted and redacted like the existing ones.

## B. Permissions

- Confirmation cards offer **Consenti per questa risposta**: further actions on that host run without cards until the panel's answer ends. Not offered for `browser_evaluate`, and not when no panel answer is running.
- Excluded sites are also refused when the panel attaches page content (this was missing).

## C. Panel

- Markdown tables.
- Export the chat as markdown.
- Edit a sent prompt (back into the composer) and regenerate the last answer.
- Recent chats: search, rename, pin (pinned chats are not dropped by the 50 cap).
- Saved prompt variables: `{{url}}`, `{{title}}`, `{{selection}}`, `{{date}}`.
- Custom instructions: global and per site, sent once per session.
- Export and import of settings (prompts, instructions, site lists, theme, language). The permission mode is never imported, and the user confirms what will be added.
- Activity log: show only failures, export as JSON.
- Keys: **Esc** stops the answer, **Alt+N** starts a new session.

## D. Page context

- Typing `@` lists the open tabs; picked tabs are attached to the prompt.
- Element picker: click an element on the page to describe it in the composer.
- Context menu: summarize the page, explain or translate the selection, ask about a link.
- A notification when an answer ends with no panel open.

## Out of scope

Scheduled or recurring prompts: they would run browser actions with nobody watching (same reason as in sub-project F).
