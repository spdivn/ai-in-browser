import { LANG_ENV } from "../../shared/constants";
import { envLang, type Lang } from "../../shared/lang";

/** Base (English) texts of the host: installer, doctor, hub, MCP server. `{name}` marks a placeholder. */
export const HOST_EN = {
  "start.noCopilot": "Copilot CLI not found. Reinstall the host with `npm run setup`.",
  "start.noAuth": "Copilot is not signed in: run `copilot login` in the terminal.",
  "copilot.exited": "copilot exited (code {code})",
  "copilot.stopped": "copilot stopped",
  "prompt.blocked": "Command not available in the panel: /{name}",
  "model.failed": "Could not change the model: {error}",
  "effort.failed": "Could not change the reasoning effort: {error}",
  "mode.failed": "Could not change the mode: {error}",
  "folder.notFound": "Folder not found: {path}. Copilot started without access to local files.",
  "tool.timeout": "Timeout: the extension did not answer.",
  "tool.argsTooLarge": "Tool arguments too large",
  "hub.stopped": "Hub stopped",
  "update.tooLarge": "Update too large for the browser: omitted.",
  "acp.charsOmitted": "{count} characters omitted",
  "acp.timeout": "{label}: no answer within {seconds}s",
  "acp.permissionTitle": "Permission request",
  "acp.replaced": "Session replaced during startup",
  "acp.noSession": "No active session",
  "ipc.notConnected": "Browser not connected: open Chrome with the AI Pilot extension enabled.",
  "ipc.connectionLost": "Connection to the browser lost.",
  "ipc.timeout": "Timeout: the browser did not answer.",
  "ipc.invalidToken": "invalid token",
  "mcp.noToken": "Missing token: run the installer (`node host/install.js` or `npm run setup`).",
  "cli.usage": "Usage: npx ai-pilot-host [{commands}] [--extension-id <ID>]…",
  "config.invalidJson": "{file} is not valid JSON ({error}). Fix or remove it and try again.",
  "config.rootNotObject": "{file}: the root must be a JSON object.",
  "config.serversNotObject": '{file}: "mcpServers" must be a JSON object.',
  "config.removeInvalidJson": '{file} is not valid JSON ({error}): remove the "{server}" entry by hand.',
  "install.usage": "Usage: install [--copy] [--extension-id <ID shown in chrome://extensions>]…",
  "install.noCopilotWin": "Copilot CLI (.exe/.cmd/.bat) not found in PATH. Install it and try again.",
  "install.noCopilot": "Copilot CLI not found in PATH. Install it and try again.",
  "install.registryFailed": "Could not write the registry key {key}: {error}",
  "install.noBrowser": "No Chromium browser found to register the host. Folders checked:\n  {dirs}",
  "install.ids": "✔ Allowed extension IDs: {ids}",
  "install.copied": "✔ Host copied to {dir}",
  "install.registered": "✔ Native host registered in:\n  {list}",
  "install.mcpAdded": "✔ MCP server added to {file}",
  "install.next": "→ Reload the extension in chrome://extensions and open the side panel.",
  "uninstall.registryKey": "registry key {key}: {error}",
  "uninstall.removed": "✔ Removed:\n  {list}",
  "uninstall.nothing": "Nothing to remove: AI Pilot does not appear to be installed.",
  "uninstall.next": "→ Remove the extension from chrome://extensions (or edge://, brave://) and restart the browser to close the host still running.",
  "doctor.reinstall": "run the installer again (node host/install.js from the release, or npm run setup)",
  "doctor.manifestMissing": "manifest missing",
  "doctor.manifestBadJson": "manifest is not valid JSON",
  "doctor.manifestInvalid": "invalid manifest",
  "doctor.manifestPath": "path points to {path}",
  "doctor.originMissing": "allowed_origins does not contain the ID {id}",
  "doctor.registryMissing": "registry key missing",
  "doctor.hostRegistered": "Native host registered: {where}",
  "doctor.noBrowser": "No browser has the native host registered correctly: {reinstall}.",
  "doctor.fixBrowsers": "For the browsers reported above, {reinstall}.",
  "doctor.launcherMissing": "Launcher {path} missing: {reinstall}.",
  "doctor.launcherUnknown": "Launcher {path} not recognized: {reinstall}.",
  "doctor.launcherNode": "The launcher uses {path}, which no longer exists: {reinstall}.",
  "doctor.launcherScript": "The launcher starts {path}, which does not exist: {reinstall}.",
  "doctor.otherFolder": "The host is registered from another folder ({dir}): to use this one, {reinstall}.",
  "doctor.unreadable": "{file} unreadable ({error}): {reinstall}.",
  "doctor.mcpMissing": '{file} does not contain the server "{server}": {reinstall}.',
  "doctor.mcpBadPaths": "The MCP server in {file} points to missing files ({paths}): {reinstall}.",
  "doctor.mcpOk": "MCP server registered in {file}",
  "doctor.nodeOld": "Node {version}: Node 20 or later is required.",
  "doctor.noAppDir": "{dir} does not exist: the host is not installed, {reinstall}.",
  "doctor.appDir": "Host folder: {dir}",
  "doctor.copilotMissing": "Copilot CLI not found at {path}: reinstall it, then {reinstall}.",
  "doctor.copilotBroken": "{path} --version does not answer: check that Copilot CLI works from the terminal.",
  "doctor.noCopilotPath": "config.json does not specify copilotPath: {reinstall}.",
  "doctor.noToken": "Token missing ({file}): {reinstall}.",
  "doctor.tokenReadable": "The token is readable by other users: run chmod 600 {file}.",
  "doctor.tokenOk": "Token present",
  "doctor.hubRunning": "Hub running and reachable",
  "doctor.hubDown": "Hub not running: open the browser with the extension and the side panel.",
  "doctor.hubRefuses": "The hub refuses the token ({error}): {reinstall}, then close and reopen the browser.",
  "doctor.recentErrors": "Recent errors in {file}:\n    {lines}",
} as const;

export type HostKey = keyof typeof HOST_EN;

/** Italian translations of the host texts. */
export const HOST_IT: Record<HostKey, string> = {
  "start.noCopilot": "Copilot CLI non trovato. Reinstalla l'host con `npm run setup`.",
  "start.noAuth": "Copilot non autenticato: esegui `copilot login` nel terminale.",
  "copilot.exited": "copilot terminato (codice {code})",
  "copilot.stopped": "copilot arrestato",
  "prompt.blocked": "Comando non disponibile nel pannello: /{name}",
  "model.failed": "Cambio modello non riuscito: {error}",
  "effort.failed": "Cambio del ragionamento non riuscito: {error}",
  "mode.failed": "Cambio di modalità non riuscito: {error}",
  "folder.notFound": "Cartella non trovata: {path}. Copilot è partito senza accesso ai file locali.",
  "tool.timeout": "Timeout: l'estensione non ha risposto.",
  "tool.argsTooLarge": "Argomenti del tool troppo grandi",
  "hub.stopped": "Hub terminato",
  "update.tooLarge": "Aggiornamento troppo grande per il browser: omesso.",
  "acp.charsOmitted": "{count} caratteri omessi",
  "acp.timeout": "{label}: nessuna risposta entro {seconds}s",
  "acp.permissionTitle": "Richiesta di permesso",
  "acp.replaced": "Sessione sostituita durante l'avvio",
  "acp.noSession": "Nessuna sessione attiva",
  "ipc.notConnected": "Browser non connesso: apri Chrome con l'estensione AI Pilot attiva.",
  "ipc.connectionLost": "Connessione al browser persa.",
  "ipc.timeout": "Timeout: il browser non ha risposto.",
  "ipc.invalidToken": "token non valido",
  "mcp.noToken": "Token mancante: esegui l'installer (`node host/install.js` o `npm run setup`).",
  "cli.usage": "Uso: npx ai-pilot-host [{commands}] [--extension-id <ID>]…",
  "config.invalidJson": "{file} non è JSON valido ({error}). Correggilo o rimuovilo e riprova.",
  "config.rootNotObject": "{file}: la radice deve essere un oggetto JSON.",
  "config.serversNotObject": '{file}: "mcpServers" deve essere un oggetto JSON.',
  "config.removeInvalidJson": '{file} non è JSON valido ({error}): rimuovi a mano la voce "{server}".',
  "install.usage": "Uso: install [--copy] [--extension-id <ID mostrato in chrome://extensions>]…",
  "install.noCopilotWin": "Copilot CLI (.exe/.cmd/.bat) non trovato nel PATH. Installalo e riprova.",
  "install.noCopilot": "Copilot CLI non trovato nel PATH. Installalo e riprova.",
  "install.registryFailed": "Impossibile scrivere la chiave di registro {key}: {error}",
  "install.noBrowser": "Nessun browser Chromium trovato per registrare l'host. Cartelle controllate:\n  {dirs}",
  "install.ids": "✔ ID estensione ammessi: {ids}",
  "install.copied": "✔ Host copiato in {dir}",
  "install.registered": "✔ Host nativo registrato in:\n  {list}",
  "install.mcpAdded": "✔ Server MCP aggiunto a {file}",
  "install.next": "→ Ricarica l'estensione in chrome://extensions e apri il side panel.",
  "uninstall.registryKey": "chiave di registro {key}: {error}",
  "uninstall.removed": "✔ Rimosso:\n  {list}",
  "uninstall.nothing": "Niente da rimuovere: AI Pilot non risulta installato.",
  "uninstall.next": "→ Rimuovi l'estensione da chrome://extensions (o edge://, brave://) e riavvia il browser per chiudere l'host ancora attivo.",
  "doctor.reinstall": "esegui di nuovo l'installer (node host/install.js della release, oppure npm run setup)",
  "doctor.manifestMissing": "manifest assente",
  "doctor.manifestBadJson": "manifest non è JSON valido",
  "doctor.manifestInvalid": "manifest non valido",
  "doctor.manifestPath": "path punta a {path}",
  "doctor.originMissing": "allowed_origins non contiene l'ID {id}",
  "doctor.registryMissing": "chiave di registro assente",
  "doctor.hostRegistered": "Host nativo registrato: {where}",
  "doctor.noBrowser": "Nessun browser ha l'host nativo registrato correttamente: {reinstall}.",
  "doctor.fixBrowsers": "Per i browser segnalati sopra, {reinstall}.",
  "doctor.launcherMissing": "Launcher {path} assente: {reinstall}.",
  "doctor.launcherUnknown": "Launcher {path} non riconosciuto: {reinstall}.",
  "doctor.launcherNode": "Il launcher usa {path}, che non esiste più: {reinstall}.",
  "doctor.launcherScript": "Il launcher avvia {path}, che non esiste: {reinstall}.",
  "doctor.otherFolder": "L'host è registrato da un'altra cartella ({dir}): se vuoi usare questa, {reinstall}.",
  "doctor.unreadable": "{file} illeggibile ({error}): {reinstall}.",
  "doctor.mcpMissing": '{file} non contiene il server "{server}": {reinstall}.',
  "doctor.mcpBadPaths": "Il server MCP in {file} punta a file inesistenti ({paths}): {reinstall}.",
  "doctor.mcpOk": "Server MCP registrato in {file}",
  "doctor.nodeOld": "Node {version}: serve Node 20 o successivo.",
  "doctor.noAppDir": "{dir} non esiste: l'host non è installato, {reinstall}.",
  "doctor.appDir": "Cartella dell'host: {dir}",
  "doctor.copilotMissing": "Copilot CLI non trovato in {path}: reinstallalo, poi {reinstall}.",
  "doctor.copilotBroken": "{path} --version non risponde: verifica che Copilot CLI funzioni dal terminale.",
  "doctor.noCopilotPath": "config.json non indica copilotPath: {reinstall}.",
  "doctor.noToken": "Token assente ({file}): {reinstall}.",
  "doctor.tokenReadable": "Il token è leggibile da altri utenti: esegui chmod 600 {file}.",
  "doctor.tokenOk": "Token presente",
  "doctor.hubRunning": "Hub in esecuzione e raggiungibile",
  "doctor.hubDown": "Hub non in esecuzione: apri il browser con l'estensione e il side panel.",
  "doctor.hubRefuses": "L'hub rifiuta il token ({error}): {reinstall}, poi chiudi e riapri il browser.",
  "doctor.recentErrors": "Errori recenti in {file}:\n    {lines}",
};

/** Whether a value names a language the host speaks. */
const isLang = (v: unknown): v is Lang => v === "en" || v === "it";

/** The starting language: the one the hub handed down to the panel's copilot (LANG_ENV), else the locale's. */
function initialLang(env: Record<string, string | undefined> = process.env): Lang {
  const inherited = env[LANG_ENV];
  return isLang(inherited) ? inherited : envLang(env);
}

let lang: Lang = initialLang();

/** Switches the language of the host texts; unknown values are ignored. */
export function setHostLang(value: unknown): void {
  if (isLang(value)) lang = value;
}

/** The language the host texts are currently given in. */
export function getHostLang(): Lang {
  return lang;
}

/** The text for `key` in the current language, with each `{name}` replaced by `vars[name]`. */
export function t(key: HostKey, vars: Record<string, string | number | null | undefined> = {}): string {
  const text = (lang === "it" ? HOST_IT : HOST_EN)[key];
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}
