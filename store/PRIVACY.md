# AI Pilot for GitHub Copilot CLI: privacy policy

_Ultimo aggiornamento / Last updated: <data di pubblicazione / publication date>_

AI Pilot is an independent open-source project. It is **not affiliated with, endorsed by or sponsored by GitHub, Inc. or Microsoft Corporation**. "GitHub" and "Copilot" are trademarks of their respective owners and are used only to describe the software this extension works with.

[Italiano](#italiano) · [English](#english)

---

## Italiano

### In breve

AI Pilot non raccoglie, non vende e non condivide dati con lo sviluppatore né con terzi. Non ha server propri, analytics, telemetria o pubblicità. Funziona solo insieme a un programma installato sul tuo computer (l'host nativo) e a GitHub Copilot CLI, che usi con il tuo account GitHub.

### Quali dati tratta e dove vanno

| Dato | Quando | Dove va |
| --- | --- | --- |
| Messaggi che scrivi nel pannello, allegati e testo selezionato | Quando li invii | All'host nativo sul tuo computer, che li passa a GitHub Copilot CLI |
| Contenuto delle pagine (testo, struttura, link, tabelle, screenshot, console, richieste di rete, cookie e storage se richiesti) | Solo quando Copilot usa uno strumento del browser, nei limiti dei permessi che hai scelto | Come sopra |
| File di una cartella locale che apri con `/folder` | Solo quando Copilot li legge, dentro quella cartella (fuori chiede conferma) | Letti da GitHub Copilot CLI sul tuo computer e inviati al modello come il resto della conversazione; l'estensione non li conserva |
| Impostazioni, prompt salvati, siti consentiti ed esclusi, suite di test, profili | Quando li modifichi | `chrome.storage.local`, solo nel tuo browser |
| Registro delle attività (strumento, sito, esito, ora; mai gli argomenti) | A ogni uso di uno strumento | `chrome.storage.local`, solo nel tuo browser |
| Screenshot di riferimento per i confronti visivi | Quando li salvi | Cache locale dell'estensione |

GitHub Copilot CLI invia a GitHub ciò che serve per rispondere, secondo i termini e l'informativa privacy di GitHub (<https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement>) e le impostazioni del tuo account Copilot. AI Pilot non controlla quel trattamento.

L'estensione comunica solo con l'host nativo locale (Native Messaging) e non apre connessioni verso Internet per conto proprio. Le pagine e le richieste che Copilot apre con gli strumenti del browser partono dal tuo browser come se le aprissi tu.

### Controlli a tua disposizione

- **Modalità dei permessi** (Lettura, Chiedi, Auto, Tutto): decide quali azioni richiedono la tua conferma.
- **Siti esclusi**: Copilot non li legge e non li usa.
- Le pagine interne del browser, il Web Store e le altre estensioni non sono mai accessibili.
- **Esecuzione di script** (`browser_evaluate`): disattivata finché non la attivi; anche dopo, ogni script ti viene mostrato e va approvato (tranne in modalità Tutto).
- I file che esporti per condividerli (HAR, segnalazione di bug) vengono ripuliti da email, IBAN, numeri di carta, valori dei campi dei moduli e chiavi segrete.
- Disinstallando l'estensione elimini tutti i dati in `chrome.storage.local`; `node host/uninstall.js` (dalla cartella dell'host) rimuove l'host.

### Dati sensibili e minori

AI Pilot non è pensato per trattare categorie particolari di dati: puoi escludere i siti che li contengono (banca, salute, posta). Non è rivolto a minori di 13 anni.

### Uso dei dati

I dati non sono usati per pubblicità, profilazione, valutazione del credito o scopi diversi dal funzionamento dell'estensione, e non sono trasferiti a terzi salvo quanto descritto sopra (GitHub Copilot CLI, su tua richiesta). Questo uso rispetta la Chrome Web Store User Data Policy, inclusi i requisiti di Limited Use.

### Contatti

Domande o richieste: <https://github.com/spdivn/copilot-in-browser/issues>.

Le modifiche a questa informativa saranno pubblicate in questa pagina con la nuova data.

---

## English

### In short

AI Pilot does not collect, sell or share data with its developer or with third parties. It has no servers of its own, no analytics, telemetry or ads. It works only together with a program installed on your computer (the native host) and with GitHub Copilot CLI, which you use with your own GitHub account.

### What data it handles and where it goes

| Data | When | Where it goes |
| --- | --- | --- |
| Messages you type in the panel, attachments and selected text | When you send them | To the native host on your computer, which passes them to GitHub Copilot CLI |
| Page content (text, structure, links, tables, screenshots, console, network requests, cookies and storage if asked) | Only when Copilot uses a browser tool, within the permissions you chose | As above |
| Files in a local folder you open with `/folder` | Only when Copilot reads them, inside that folder (elsewhere it asks first) | Read by GitHub Copilot CLI on your computer and sent to the model like the rest of the conversation; the extension does not keep them |
| Settings, saved prompts, allowed and excluded sites, test suites, profiles | When you change them | `chrome.storage.local`, only in your browser |
| Activity log (tool, site, outcome, time; never the arguments) | On every tool use | `chrome.storage.local`, only in your browser |
| Reference screenshots for visual comparisons | When you save them | The extension's local cache |

GitHub Copilot CLI sends GitHub what it needs to answer, under GitHub's terms and privacy statement (<https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement>) and your Copilot account settings. AI Pilot does not control that processing.

The extension talks only to the local native host (Native Messaging) and opens no Internet connections of its own. The pages and requests Copilot opens with the browser tools leave your browser as if you opened them yourself.

### Your controls

- **Permission mode** (Read, Ask, Auto, All): decides which actions need your confirmation.
- **Excluded sites**: Copilot neither reads nor uses them.
- Internal browser pages, the Web Store and other extensions are never accessible.
- **Running scripts** (`browser_evaluate`): off until you turn it on; even then every script is shown to you and must be approved (except in All mode).
- Files you export to share (HAR, bug report) are stripped of emails, IBANs, card numbers, form field values and secret keys.
- Uninstalling the extension deletes everything in `chrome.storage.local`; `node host/uninstall.js` (from the host folder) removes the host.

### Sensitive data and children

AI Pilot is not meant to process special categories of data: you can exclude the sites that hold them (banking, health, mail). It is not directed at children under 13.

### Use of data

Data is not used for advertising, profiling, creditworthiness or any purpose other than running the extension, and is not transferred to third parties except as described above (GitHub Copilot CLI, at your request). This use complies with the Chrome Web Store User Data Policy, including the Limited Use requirements.

### Contact

Questions or requests: <https://github.com/spdivn/copilot-in-browser/issues>.

Changes to this policy will be posted on this page with a new date.
