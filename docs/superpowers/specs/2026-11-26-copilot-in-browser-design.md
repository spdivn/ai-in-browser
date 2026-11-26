# Copilot in Browser — Design

## Obiettivo
Estensione Chromium (MV3) simile a "Claude in Chrome" che:
1. offre una chat con GitHub Copilot CLI in un **side panel**, con il contesto della pagina;
2. permette a Copilot (sia dal side panel sia da `copilot` lanciato nel terminale) di **leggere e controllare** le tab del browser reale.

Uso personale/team: estensione caricata "unpacked", installazione con script locale. OS supportati: Linux, macOS, Windows.

## Non-obiettivi
- Pubblicazione sul Chrome Web Store.
- Supporto Firefox/Safari.
- Esecuzione di Copilot dentro il browser (Copilot gira sempre come processo locale).

## Architettura

```
Chrome: Side Panel (UI) + Service Worker (esecuzione tool, permessi)
   │ Native Messaging (stdio, JSON con prefisso lunghezza)
Hub (Node, avviato dal service worker via connectNative all'avvio di Chrome; vive quanto Chrome)
   ├─ spawn `copilot --acp --allow-tool copilot-in-browser`  (ACP JSON-RPC su stdio) — sessione chat del side panel
   └─ server IPC locale (unix socket / named pipe Windows), autenticato con token
          ▲
browser-mcp (server MCP stdio) ── usato da `copilot --acp` e da `copilot` nel terminale
                                  (entrambi via ~/.copilot/mcp-config.json, server `copilot-in-browser`)
```

### Componenti
| Componente | Responsabilità | Dipendenze |
|---|---|---|
| `extension/` service worker | Ponte Native Messaging; esecuzione tool su tab; motore permessi | API Chrome |
| `extension/` side panel | Chat, card di conferma, selettore modalità, stato connessione | service worker (runtime messaging) |
| `host/hub` | Gestisce processo `copilot --acp`; traduce ACP ↔ messaggi estensione; server IPC per browser-mcp | Node ≥ 20, `copilot` nel PATH |
| `host/browser-mcp` | Server MCP stdio; inoltra tool call all'hub via IPC | `@modelcontextprotocol/sdk` |
| `host/install` | Registra manifest Native Messaging (Linux/mac: file JSON nelle cartelle dei browser presenti, incluso Chromium snap; Windows: registry HKCU) e voce `copilot-in-browser` in `$COPILOT_HOME/mcp-config.json` (default `~/.copilot`); scrive token, `config.json` (percorso di `copilot`) e il launcher `hub.sh`/`hub.bat` (fissa il percorso assoluto di `node`) in `~/.copilot-in-browser/`. Flatpak non supportato | Node |
| `shared/` | Tipi e schemi del protocollo estensione↔hub | — |

### IPC
- Percorso socket: `~/.copilot-in-browser/hub.sock` (Linux/mac), `\\.\pipe\copilot-in-browser-<user>` (Windows).
- Token casuale generato dall'installer in `~/.copilot-in-browser/token` (permessi 0600); browser-mcp lo invia come primo messaggio, l'hub chiude connessioni non autenticate.
- Messaggi: JSON delimitato da newline, `{id, type, payload}`.

## Tool MCP (prefisso `browser_`)
Lettura: `tabs_list`, `tab_select`, `get_page_text`, `read_page` (albero accessibile semplificato; ogni elemento interattivo ha un `ref` stabile per la durata dello snapshot), `find` (testo o selettore CSS), `screenshot` (JPEG della tab attiva via `captureVisibleTab`).

Azione: `navigate`, `click(ref)`, `type(ref, text)`, `press_key(key)`, `scroll(direction|ref)`, `tab_new(url)`, `tab_close(tabId)`.

Esecuzione via `chrome.scripting.executeScript`; `chrome.debugger` solo dove serve input "trusted" (`press_key`).

## Permessi
Modalità globale selezionabile nel side panel, salvata in `chrome.storage.local`:
- **Sola lettura**: tool di azione rifiutati con errore testuale per il modello.
- **Chiedi** (default): ogni azione mostra una card ("Click su 'Invia' in example.com" — Consenti / Nega). Timeout 60 s ⇒ negato.
- **Automatico**: azioni senza conferma sui domini in allowlist (inclusi i sottodomini); sugli altri mostra la card con in più "Consenti sempre per questo sito", che aggiunge il dominio all'allowlist.

Regole fisse: bloccati sempre `chrome://`, `chrome-extension://`, `edge://`, Chrome Web Store. Le richieste dal terminale usano lo stesso motore; se il side panel è chiuso: badge sull'icona + notifica di sistema, la card appare all'apertura.

Le richieste di permesso ACP di Copilot (shell, scrittura file) sono mostrate con la stessa UI di conferma.

## Overlay nella pagina
Mentre Copilot usa i tool su una tab: bordo luminoso viola + pill in alto "Copilot sta lavorando qui" con icona Copilot, e un cursore animato che si sposta sull'elemento bersaglio con un'etichetta dell'azione ("Clic", "Digitazione", "Scorrimento giù"…). Shadow DOM, `pointer-events: none`; nascosto negli screenshot; sparisce a fine risposta o dopo 15 s di inattività.

## UI side panel
- Chat con streaming markdown (testo sanitizzato), una riga di stato per ogni tool call.
- Barra: stato (hub / copilot / sessione), selettore modalità, "Nuova sessione", directory di lavoro (default home utente).
- Toggle "Allega pagina corrente": aggiunge URL, titolo e testo della pagina al prompt.

## Gestione errori
- Hub non installato (`connectNative` fallisce): schermata con istruzioni `npm run install-host`.
- `copilot` assente o non autenticato: messaggio con `copilot login`.
- browser-mcp senza hub attivo: errore tool "Browser non connesso: apri Chrome con l'estensione attiva".
- Tab chiusa/navigata durante un tool o `ref` non valido: errore descrittivo, il modello rifà `read_page`.
- Crash di `copilot --acp`: stato "sessione terminata" e pulsante riavvia.

## Testing
- Vitest (unit): codec Native Messaging, protocollo IPC + autenticazione token, motore permessi (modalità × dominio × tipo tool), mapping ACP ↔ messaggi UI, generazione manifest install per i tre OS.
- Smoke test dell'host (`npm run smoke`): installer in una HOME isolata (`.smoke/home`), `browser-mcp` senza hub, hub avviato tramite launcher con finta estensione; `--prompt` aggiunge un prompt reale a `copilot --acp`.
- Test manuale e2e documentato nel README con pagina fixture `test/fixtures/form.html`.

## Stack
TypeScript ovunque; host ed estensione bundlati con esbuild; host in Node (nessuna dipendenza nativa).
