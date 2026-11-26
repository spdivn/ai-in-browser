# Copilot in Browser

Estensione Chromium (Chrome, Edge, Brave, Chromium) che porta **GitHub Copilot CLI** in un side panel e gli permette di leggere e controllare le tab del browser — anche quando usi `copilot` dal terminale.

```
Side panel + service worker ──Native Messaging──► hub (Node) ──► copilot --acp   (chat del side panel)
                                                   ▲ socket locale + token
             copilot (terminale) / copilot --acp ──► browser-mcp (server MCP "copilot-in-browser")
```

L'hub è avviato da Chrome tramite Native Messaging quando l'estensione si carica e resta attivo finché Chrome è aperto: è lui a servire i tool `browser_*` sia alla chat del side panel sia al `copilot` lanciato nel terminale.

## Requisiti

- **Node.js ≥ 20**. L'installer scrive nel launcher e nella configurazione MCP il percorso assoluto del `node` con cui lo esegui (es. quello di nvm), perché Chrome avvia l'host con un `PATH` minimale. **Se cambi versione di Node (o la rimuovi) riesegui l'installer.**
- **GitHub Copilot CLI** installato, nel `PATH` e autenticato (`copilot login`). L'installer salva il percorso di `copilot` che trova nel `PATH`.
- **Chrome / Chromium / Edge / Brave ≥ 116**, su Linux, macOS o Windows.

## Installazione

1. Compila:
   ```bash
   npm install
   npm run build        # genera dist/host e dist/extension
   ```
2. Apri `chrome://extensions` (o `edge://extensions`, `brave://extensions`), attiva **Modalità sviluppatore**, clicca **Carica estensione non pacchettizzata** e seleziona la cartella `dist/extension`.
3. Copia l'**ID** dell'estensione (32 lettere `a`–`p`, mostrato nella scheda dell'estensione). Lo trovi anche nel side panel: finché l'host non è installato, il messaggio d'errore mostra il comando esatto da lanciare.
4. Registra l'host nativo dalla cartella del progetto:
   ```bash
   npm run install-host -- --extension-id <ID>
   ```
   (`install-host` ricompila e poi esegue `dist/host/install.js`; l'unica opzione è `--extension-id`, obbligatoria.)
5. Ricarica l'estensione in `chrome://extensions` e clicca la sua icona: si apre il side panel, lo stato passa a **Pronto**.

Riesegui il passo 4 se cambi versione di Node, sposti la cartella del progetto (i percorsi in `dist/host` sono assoluti) o l'ID dell'estensione cambia (ad esempio caricandola da un'altra cartella).

### Cosa scrive l'installer

| Percorso | Contenuto |
|---|---|
| `~/.copilot-in-browser/` (permessi `0700`) | cartella dell'app |
| `~/.copilot-in-browser/token` (`0600`) | token casuale per l'IPC hub ↔ browser-mcp (creato solo se manca) |
| `~/.copilot-in-browser/config.json` | `{ "copilotPath": "…" }`, percorso di `copilot` trovato nel `PATH` |
| `~/.copilot-in-browser/hub.sh` (Windows: `hub.bat`) | launcher che fissa il `node` corrente ed esegue `dist/host/hub.js` |
| Manifest Native Messaging `com.github.copilot_in_browser.json` | vedi sotto; `allowed_origins` contiene solo `chrome-extension://<ID>/` |
| `$COPILOT_HOME/mcp-config.json` (default `~/.copilot/mcp-config.json`) | aggiunge/aggiorna il server `copilot-in-browser` (`node dist/host/browser-mcp.js`, `tools: ["*"]`) conservando gli altri server; se il file non è JSON valido l'installer si ferma senza toccare nulla |

Manifest Native Messaging, scritti **solo per i browser la cui cartella profilo esiste**:

- **Linux**: `~/.config/{google-chrome,chromium,microsoft-edge,BraveSoftware/Brave-Browser}/NativeMessagingHosts/` e, per Chromium snap, `~/snap/chromium/common/chromium/NativeMessagingHosts/` (se esiste `~/snap/chromium`).
- **macOS**: `~/Library/Application Support/{Google/Chrome,Chromium,Microsoft Edge,BraveSoftware/Brave-Browser}/NativeMessagingHosts/`.
- **Windows**: il manifest va in `%USERPROFILE%\.copilot-in-browser\` e viene registrato in `HKCU\Software\{Google\Chrome,Chromium,Microsoft\Edge,BraveSoftware\Brave-Browser}\NativeMessagingHosts\com.github.copilot_in_browser`.

Se non trova nessun browser l'installer termina con errore elencando le cartelle controllate. I browser **Flatpak** (`~/.var/app/…`) non sono supportati.

A runtime l'hub crea anche `~/.copilot-in-browser/hub.sock` (socket Unix `0600`; su Windows la named pipe `\\.\pipe\copilot-in-browser-<utente>`) e il log `~/.copilot-in-browser/hub.log`.

## Uso

### Side panel
- Chatta con Copilot (risposte in streaming in markdown, una riga di stato per ogni tool call). **Stop** interrompe la risposta, **Nuova sessione** riavvia `copilot --acp`.
- **Allega pagina corrente** aggiunge URL, titolo e testo della tab attiva al prompt.
- **Impostazioni**: cartella di lavoro della sessione (default: home utente) e siti consentiti in modalità Automatico (rimovibili).
- Le richieste di permesso di Copilot stesso (comandi shell, scrittura file…) compaiono come card con le opzioni proposte da Copilot.
- Riaprendo il side panel si rivede la cronologia della sessione corrente finché il service worker resta attivo.

### Permessi (selettore in alto, salvato in `chrome.storage.local`)
- **Sola lettura**: Copilot può solo leggere tab, pagine e screenshot; le azioni vengono rifiutate.
- **Chiedi** (default): ogni azione (click, digitazione, navigazione, tasti, scroll, apertura/chiusura tab) mostra una card **Consenti / Nega**. Senza risposta entro 60 s l'azione è negata.
- **Automatico**: azioni senza conferma sui siti in allowlist (sottodomini inclusi); altrove la card offre anche **Consenti sempre per questo sito**, che aggiunge il dominio.
- Sempre bloccate, in ogni modalità: pagine `chrome://`, `chrome-extension://`, `chrome-untrusted://`, `edge://`, `brave://`, `devtools://`, `view-source:` e il Chrome Web Store ("Pagina protetta"). `browser_navigate`/`browser_tab_new` accettano solo URL `http(s)` (più `about:blank`).
- Se la tab cambia dominio tra la conferma e l'esecuzione, l'azione viene annullata.

### I 13 tool (server MCP `copilot-in-browser`)

| Tool | Tipo | Cosa fa |
|---|---|---|
| `browser_tabs_list` | lettura | elenca le tab (id, titolo, URL); `*` marca la tab bersaglio |
| `browser_tab_select` | lettura | porta in primo piano una tab e la rende bersaglio |
| `browser_get_page_text` | lettura | titolo, URL e testo visibile (max 20 000 caratteri) |
| `browser_read_page` | lettura | albero di accessibilità semplificato con ref `[e12]` per gli elementi interattivi (password mascherate) |
| `browser_find` | lettura | cerca elementi per testo visibile o selettore CSS, restituisce i ref |
| `browser_screenshot` | lettura | JPEG dell'area visibile (senza overlay) |
| `browser_navigate` | azione | va a un URL, oppure `back` / `forward` |
| `browser_click` | azione | click su un ref |
| `browser_type` | azione | imposta il valore di input/textarea/contenteditable o sceglie un'opzione di `<select>` |
| `browser_press_key` | azione | preme un tasto (Enter, Tab, Escape, Backspace, frecce, PageUp/Down, Home, End) come input "trusted" |
| `browser_scroll` | azione | scorre su/giù o porta in vista un ref |
| `browser_tab_new` | azione | apre una tab con un URL e la rende bersaglio |
| `browser_tab_close` | azione | chiude una tab per id |

Mentre Copilot agisce su una pagina compaiono un bordo viola, la pill "Copilot sta lavorando qui" e un cursore animato con l'etichetta dell'azione; l'overlay sparisce a fine risposta o dopo 15 s di inattività.

`browser_press_key` usa `chrome.debugger`: per un istante Chrome mostra la barra gialla "… ha avviato il debug di questo browser". È normale; la sessione di debug viene chiusa subito dopo il tasto.

### Dal terminale
Con il browser aperto e l'estensione attiva, `copilot` vede i tool `browser_*` tramite `~/.copilot/mcp-config.json`:

```bash
copilot                                    # interattivo: "leggi la pagina aperta nel browser e riassumila"
copilot -p "Usa browser_tabs_list e dimmi i titoli delle tab aperte" --allow-tool copilot-in-browser
```

Le conferme delle azioni seguono la modalità scelta nel side panel. Se il side panel è chiuso compaiono un badge sull'icona e una notifica di sistema; la card è visibile quando apri il panel. Se il browser non è aperto i tool rispondono "Browser non connesso: apri Chrome con l'estensione Copilot in Browser attiva."

## Sviluppo

```bash
npm test             # unit test (Vitest)
npm run typecheck    # tsc --noEmit
npm run build        # dist/host + dist/extension
npm run smoke        # build + smoke test dell'host (vedi sotto)
```

### Smoke test dell'host
`npm run smoke` (Linux/macOS) **non tocca il tuo profilo**: esegue l'installer con `HOME` e `COPILOT_HOME` puntati a `.smoke/home` (ignorata da git) e verifica manifest, launcher, token, merge di `mcp-config.json`; poi controlla che `browser-mcp` esponga 13 tool e risponda "Browser non connesso" senza hub; infine avvia l'hub tramite il launcher (come fa Chrome) con una finta estensione sul canale Native Messaging e verifica che una chiamata MCP arrivi all'estensione e torni indietro.

```bash
npm run build && node scripts/smoke.mjs --prompt
```
aggiunge un prompt reale a `copilot --acp` (serve `copilot login`; per l'autenticazione usa il tuo `COPILOT_HOME`, senza modificarne `mcp-config.json`). Atteso: `status starting`, `status ready`, righe `session.update … agent_message_chunk`, `prompt.done end_turn`.

### Verifica end-to-end manuale
1. `npm run install-host -- --extension-id <ID>`, ricaricare l'estensione, aprire il side panel: stato **Pronto**.
2. Servire la fixture: `python3 -m http.server 8765 -d test/fixtures` (o `npx --yes http-server test/fixtures -p 8765`) e aprire `http://localhost:8765/form.html`.
3. Modalità **Chiedi**: "Compila il campo Nome con 'Ivan' e invia il form". Attese: card di conferma per `browser_type` e `browser_click`; dopo **Consenti** la pagina mostra "Inviato: Ivan". Nel frattempo: bordo viola + pill "Copilot sta lavorando qui", cursore viola sul campo Nome ("Digitazione") e poi su "Invia" ("Clic", con onda); a risposta conclusa l'overlay sparisce.
4. Modalità **Sola lettura**: stessa richiesta → Copilot riferisce che l'azione è disattivata; la pagina non cambia.
5. Modalità **Automatico**: alla prima azione scegliere **Consenti sempre per questo sito** → `localhost` compare in Impostazioni; la richiesta successiva non chiede conferma.
6. **Allega pagina corrente** + "Di cosa parla questa pagina?" → risposta basata sulla fixture.
7. "Premi Tab nella pagina" → barra gialla di debug per un istante, il focus si sposta.
8. Aprire `chrome://settings` e chiedere di leggerla → errore "Pagina protetta".
9. `browser_screenshot` ("fai uno screenshot della pagina") → l'immagine non contiene l'overlay.
10. Terminale: `copilot -p "Usa browser_tabs_list e dimmi i titoli delle tab aperte" --allow-tool copilot-in-browser` → elenco corretto.
11. Chiudere il side panel, dal terminale chiedere un click in modalità Chiedi → badge + notifica; riaprendo il panel la card è presente.

## Risoluzione problemi

- **"Host nativo non disponibile (Specified native messaging host not found)"**: installer non eseguito, ID sbagliato o browser non rilevato (controlla l'output dell'installer: elenca le cartelle in cui ha scritto il manifest). Riesegui `npm run install-host -- --extension-id <ID>` e ricarica l'estensione.
- **"Native host has exited" / l'hub muore subito**: di solito il `node` fissato nel launcher non esiste più (versione nvm rimossa) o `dist/` è stata cancellata/spostata. Riesegui l'installer. Dettagli in `~/.copilot-in-browser/hub.log`.
- **"Copilot CLI non trovato"**: `copilot` è stato spostato o reinstallato altrove; riesegui l'installer (salva il percorso in `config.json`).
- **"Copilot non autenticato"**: `copilot login` nel terminale, poi **Nuova sessione**.
- **"Browser non connesso" dal terminale**: il browser non è aperto, l'estensione è disattivata o l'host non parte (vedi sopra). Con più profili/browser attivi serve il terminale solo l'ultimo hub avviato (il più recente prende il socket).
- **"Token mancante"**: `~/.copilot-in-browser/token` assente; riesegui l'installer.
- **"…mcp-config.json non è JSON valido"**: correggi o rimuovi il file e riesegui l'installer.
- **Chromium snap**: il manifest viene scritto, ma il confinamento snap potrebbe impedire l'avvio del launcher in `~/.copilot-in-browser`; se l'hub non parte usa Chrome/Chromium non-snap.
- **Pagina "Pagina protetta"**: comportamento voluto per le pagine interne del browser e il Web Store.

## Disinstallazione

Non c'è uno script di disinstallazione. A mano:
1. Rimuovi l'estensione da `chrome://extensions`.
2. Elimina i file `com.github.copilot_in_browser.json` nelle cartelle `NativeMessagingHosts` elencate sopra (Windows: `reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.github.copilot_in_browser" /f`, e analoghe per Chromium, Edge, Brave).
3. Elimina `~/.copilot-in-browser/`.
4. Rimuovi la voce `copilot-in-browser` da `mcpServers` in `~/.copilot/mcp-config.json` (o `$COPILOT_HOME/mcp-config.json`).

## Note di sicurezza

- Solo l'estensione con l'ID indicato (`allowed_origins`) può avviare l'host nativo.
- Il socket/pipe dell'hub accetta comandi solo da client che presentano il token di `~/.copilot-in-browser/token` (cartella `0700`, file e socket `0600`); connessioni non autenticate vengono chiuse dopo 5 s. Qualunque processo del tuo utente che legga il token può però controllare il browser: è lo stesso perimetro di fiducia di Copilot CLI.
- La sessione del side panel avvia `copilot --acp --allow-tool copilot-in-browser`: Copilot non chiede conferme proprie per i tool del browser perché il controllo è fatto dall'estensione (modalità + allowlist + pagine protette). Gli altri permessi di Copilot (shell, file) restano soggetti alle sue conferme, mostrate nel side panel.
- L'estensione ha `host_permissions: <all_urls>` e il permesso `debugger`: i contenuti delle pagine aperte possono finire nel contesto del modello. Usa **Sola lettura** o **Chiedi** su siti sensibili e ricorda che il testo di una pagina può contenere istruzioni malevole (prompt injection): rileggi le card di conferma prima di consentire.
- I campi password sono mascherati in `browser_read_page`, ma `browser_get_page_text` e gli screenshot mostrano ciò che è visibile nella pagina.
