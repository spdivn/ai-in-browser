# Sub-project A: new tools, tool robustness, "Tutto" mode

Scope chosen autonomously (the user asked for "A" plus an approve-everything mode with a warning, and is not available for questions).

## New tools (17 → 20)

- `browser_hover` (action) `{ ref }`: scrolls the element into view and moves the real mouse pointer to its centre (`Input.dispatchMouseEvent` `mouseMoved` through `withDebugger`), so CSS `:hover` menus and tooltips open. A page script `refPoint(ref)` returns the centre in viewport CSS px, or the usual "Ref non valido o scaduto" error.
- `browser_fill_form` (action) `{ fields: [{ ref, value }] }`, 1 to 20 fields: fills them in order with the same logic as `browser_type`, stops at the first failure and reports which fields were filled. One confirmation card lists every field. Needs an `array` param type in `ParamSpec` (`items`: object params), turned into `z.array(z.object(...))` by `zodShape`.
- `browser_wait_for` (read) `{ text?, selector?, state?: "visible" | "gone", timeout?: seconds }`: polls the page every 250 ms until the visible text contains `text` and/or a visible element matches `selector` (or, with `gone`, until they are no longer there). Default 10 s, max 30 s. At least one of `text`/`selector` is required. On timeout: error "Timeout: … non trovato dopo N s".

`browser_navigate` also accepts `"reload"` (waits for the load like the others).

## Robustness

- After `browser_click` and `browser_press_key`, if the tab started a navigation, wait for it to finish (max 15 s) and append "La pagina è cambiata: titolo (url)" to the result, so the model knows its refs are stale.
- Every page script call (`runInTab`) gets a 15 s timeout: a page blocked by an `alert`/`confirm` dialog or an endless loop returns "La pagina non risponde (forse una finestra di dialogo aperta)" instead of hanging the tool until Copilot's own timeout.

## Mode "⚠️ Tutto" (approve everything)

- New `Mode` value `"all"`. `decide`: every action is allowed without a card on any site, `browser_evaluate` included. Still denied: protected pages and excluded sites (they are about what the model may see, not approvals).
- Panel: fourth option in the mode selector. Choosing it opens a `<dialog>` with the warning: "Con Tutto, Copilot esegue ogni azione su qualsiasi sito senza chiederti conferma: può inviare moduli, fare acquisti, cancellare dati o eseguire script. Una pagina malevola può sfruttarlo. Attivala solo se segui quello che fa." Buttons **Attiva** / **Annulla**; Annulla (or Escape) restores the previous mode.
- While active, a red line under the header: "⚠️ Approva tutto attivo: nessuna conferma." with a **Disattiva** button (back to Chiedi).
- The mode is stored like the others (`perm.mode`); a terminal client follows it too.

## Testing

- Unit: `decide` with `all`; `zodShape` with an array param; page scripts `refPoint` and `waitCheck`; panel: choosing Tutto asks, Annulla restores, Attiva saves and shows the warning line, Disattiva returns to Chiedi.
- e2e: hover opens a CSS hover menu in the fixture; fill_form fills two fields with one card; wait_for sees text added after a delay; Tutto mode runs evaluate without a card.

## Out of scope

Drag and drop, file upload, dialog handling (accept/dismiss), multiple-tab batch tools.
