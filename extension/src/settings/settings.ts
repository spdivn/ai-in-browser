import { DEFAULT_PERMISSIONS, addToAllowlist, addToBlocklist, hostOf, type PermissionState } from "../background/permissions";
import type { ActivityEntry } from "../background/activity-log";
import { getLang, localize, resolveLang, setLang, t, type Lang } from "../i18n";
import { download } from "../sidepanel/download";
import { fieldError, undoToast } from "../sidepanel/feedback";
import { casesText, checkArgs, parseCases, startUrl, type QaSuite } from "../sidepanel/qa-suite";
import { saveProfile, type Profile } from "../sidepanel/profiles";
import { NO_INSTRUCTIONS, saveSiteInstruction, type Instructions } from "../sidepanel/instructions";
import { isValidName, savePrompt, type SavedPrompt } from "../sidepanel/saved-prompts";
import { exportBackup, mergeBackup, parseBackup, type Backup } from "../sidepanel/settings-io";
import { renderSwatches } from "../sidepanel/swatches";
import { DEFAULT_THEME, applyTheme, type Scheme, type ThemeSettings } from "../sidepanel/theme";

/** The page element with this id. */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Saves settings; the panel and the service worker react to the change. */
const store = (values: Record<string, unknown>) => void chrome.storage.local.set(values).catch(() => {});

let perm: PermissionState = DEFAULT_PERMISSIONS;
let theme: ThemeSettings = DEFAULT_THEME;
let savedPrompts: SavedPrompt[] = [];
let instructions: Instructions = NO_INSTRUCTIONS;
let activityLog: ActivityEntry[] = [];

// Sections.
const tabs = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];
/** Shows one section of the settings page. */
function showTab(name: string): void {
  const known = tabs.some((b) => b.dataset.tab === name) ? name : "general";
  for (const b of tabs) {
    const selected = b.dataset.tab === known;
    b.setAttribute("aria-selected", String(selected));
    b.tabIndex = selected ? 0 : -1;
    $(`tab-${b.dataset.tab}`).hidden = !selected;
  }
}
for (const b of tabs) {
  b.onclick = () => {
    history.replaceState(null, "", `#${b.dataset.tab}`);
    showTab(b.dataset.tab!);
  };
}
$("settings-root")
  .querySelector("nav")!
  .addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const edge = e.key === "Home" ? tabs[0] : e.key === "End" ? tabs.at(-1) : undefined;
    if (!step && !edge) return;
    e.preventDefault();
    const at = tabs.findIndex((b) => b.getAttribute("aria-selected") === "true");
    const next = edge ?? tabs[(at + step + tabs.length) % tabs.length]!;
    next.click();
    next.focus();
  });
showTab(location.hash.slice(1));

// General.
const langEl = $<HTMLSelectElement>("lang");
const debugEl = $<HTMLInputElement>("debug");
const selectionEl = $<HTMLInputElement>("selection-button");
const browserOnlyEl = $<HTMLInputElement>("browser-only");
const errorBadgeEl = $<HTMLInputElement>("error-badge");
const scriptsEl = $<HTMLInputElement>("scripts");
scriptsEl.onchange = () => store({ scripts: scriptsEl.checked });
errorBadgeEl.onchange = () => store({ errorBadge: errorBadgeEl.checked });
browserOnlyEl.onchange = () => store({ browserOnly: browserOnlyEl.checked });
langEl.onchange = () => store({ lang: langEl.value });
debugEl.onchange = () => store({ debug: debugEl.checked });
selectionEl.onchange = () => store({ selectionButton: selectionEl.checked });

// Site lists: allowed in Auto mode, and excluded from every tool.
const SITE_LISTS = [
  { key: "allowlist", add: addToAllowlist, list: $("allowlist"), form: $<HTMLFormElement>("allow-form"), input: $<HTMLInputElement>("allow-input") },
  { key: "blocklist", add: addToBlocklist, list: $("blocklist"), form: $<HTMLFormElement>("block-form"), input: $<HTMLInputElement>("block-input") },
] as const;

/** The host typed in a field (an address works too); undefined when it is not one. */
function typedHost(raw: string): string | undefined {
  const host = hostOf(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)?.toLowerCase();
  return raw && host?.includes(".") && !/\s/.test(raw) ? host : undefined;
}

/** A "remove" button for a list entry. */
function removeButton(name: string, onClick: () => void): HTMLButtonElement {
  const rm = document.createElement("button");
  rm.type = "button";
  rm.textContent = t("remove");
  rm.setAttribute("aria-label", t("remove.named", { name }));
  rm.onclick = onClick;
  return rm;
}

/** Removes something, offering to put it back. */
function removeWithUndo(name: string, remove: () => void, restore: () => void): void {
  remove();
  undoToast(document.body, t("undo.removed", { name }), restore);
}

/** A list row: a bold name, a one-line preview and Remove. */
function entry(name: string, preview: string, remove: () => void): HTMLLIElement {
  const li = document.createElement("li");
  const title = document.createElement("strong");
  title.textContent = name;
  const text = document.createElement("span");
  text.className = "prompt-text";
  text.textContent = preview;
  li.append(title, text, removeButton(name, remove));
  return li;
}

/** Draws the allowed and excluded sites. */
function renderSites(): void {
  for (const { key, list } of SITE_LISTS) {
    const hosts = perm[key] ?? [];
    list.replaceChildren(
      ...hosts.map((host) => {
        const li = document.createElement("li");
        li.textContent = host;
        li.append(
          removeButton(host, () =>
            removeWithUndo(
              host,
              () => store({ perm: { ...perm, [key]: hosts.filter((h) => h !== host) } }),
              () => store({ perm: { ...perm, [key]: [...(perm[key] ?? []).filter((h) => h !== host), host] } }),
            ),
          ),
        );
        return li;
      }),
    );
  }
}

for (const { form, input, add } of SITE_LISTS) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const host = typedHost(input.value.trim());
    if (!host) {
      fieldError(input, t("allowlist.invalid"));
      return;
    }
    fieldError(input, "");
    input.value = "";
    store({ perm: add(perm, host) });
  });
  input.oninput = () => fieldError(input, "");
}

// Saved prompts and custom instructions.
function storePrompts(list: SavedPrompt[]): void {
  savedPrompts = list;
  renderPrompts();
  store({ savedPrompts });
}

/** Draws the saved prompts. */
function renderPrompts(): void {
  $("prompt-list").replaceChildren(
    ...savedPrompts.map((p) =>
      entry(`/${p.name}`, p.text, () =>
        removeWithUndo(
          `/${p.name}`,
          () => storePrompts(savedPrompts.filter((q) => q.name !== p.name)),
          () => storePrompts(savePrompt(savedPrompts, p.name, p.text)),
        ),
      ),
    ),
  );
}

const promptNameEl = $<HTMLInputElement>("prompt-name");
const promptTextEl = $<HTMLTextAreaElement>("prompt-text");
$<HTMLFormElement>("prompt-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = promptNameEl.value.trim().replace(/^\//, "");
  const text = promptTextEl.value.trim();
  const valid = isValidName(name);
  fieldError(promptNameEl, valid ? "" : t("prompts.badName"));
  if (valid) fieldError(promptTextEl, text ? "" : t("prompts.noText"));
  if (!valid || !text) return;
  storePrompts(savePrompt(savedPrompts, name, text));
  promptNameEl.value = "";
  promptTextEl.value = "";
});

const instructionsEl = $<HTMLTextAreaElement>("instructions");
const siteHostEl = $<HTMLInputElement>("site-host");
const siteTextEl = $<HTMLTextAreaElement>("site-text");

/** Saves and redraws the standing instructions. */
function storeInstructions(next: Instructions): void {
  instructions = next;
  renderInstructions();
  store({ instructions });
}

/** Draws the global and per-site instructions. */
function renderInstructions(): void {
  if (document.activeElement !== instructionsEl) instructionsEl.value = instructions.global;
  $("site-list").replaceChildren(
    ...instructions.sites.map((site) =>
      entry(site.host, site.text, () =>
        removeWithUndo(
          site.host,
          () => storeInstructions({ ...instructions, sites: instructions.sites.filter((s) => s !== site) }),
          () => storeInstructions(saveSiteInstruction(instructions, site.host, site.text)),
        ),
      ),
    ),
  );
}

instructionsEl.onchange = () => storeInstructions({ ...instructions, global: instructionsEl.value.trim() });
$<HTMLFormElement>("site-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const host = typedHost(siteHostEl.value.trim());
  const text = siteTextEl.value.trim();
  fieldError(siteHostEl, host ? "" : t("allowlist.invalid"));
  if (host) fieldError(siteTextEl, text ? "" : t("prompts.noText"));
  if (!host || !text) return;
  storeInstructions(saveSiteInstruction(instructions, host, text));
  siteHostEl.value = "";
  siteTextEl.value = "";
});

// QA suites.
let suites: QaSuite[] = [];
const suiteNameEl = $<HTMLInputElement>("suite-name");
const suiteCasesEl = $<HTMLTextAreaElement>("suite-cases");
const suiteUrlEl = $<HTMLInputElement>("suite-url");

/** Saves and redraws the QA suites. */
function storeSuites(list: QaSuite[]): void {
  suites = list;
  renderSuites();
  store({ qaSuites: list });
}

/** Draws the QA suites with their edit and remove buttons. */
function renderSuites(): void {
  $("suite-list").replaceChildren(
    ...suites.map((suite) => {
      const li = entry(suite.name, [suite.url, casesText(suite.cases)].filter(Boolean).join("\n"), () =>
        removeWithUndo(
          suite.name,
          () => storeSuites(suites.filter((s) => s.name !== suite.name)),
          () => storeSuites([...suites.filter((s) => s.name !== suite.name), suite]),
        ),
      );
      // Clicking the name brings the suite back into the form, to change it.
      li.querySelector("strong")!.onclick = () => {
        suiteNameEl.value = suite.name;
        suiteUrlEl.value = suite.url ?? "";
        suiteCasesEl.value = casesText(suite.cases);
      };
      return li;
    }),
  );
}

$<HTMLFormElement>("suite-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = suiteNameEl.value.trim();
  const cases = parseCases(suiteCasesEl.value);
  fieldError(suiteNameEl, name ? "" : t("prompts.noText"));
  if (name) fieldError(suiteCasesEl, cases.length ? "" : t("suites.invalid"));
  if (!name || !cases.length) return;
  const unknown = cases.flatMap((c) => c.checks ?? []).find((check) => !checkArgs(check));
  fieldError(suiteCasesEl, unknown ? t("suites.badCheck", { check: unknown }) : "");
  if (unknown) return;
  const url = startUrl(suiteUrlEl.value);
  const wrong = !!suiteUrlEl.value.trim() && !url;
  fieldError(suiteUrlEl, wrong ? t("suites.badUrl") : "");
  if (wrong) return;
  storeSuites([...suites.filter((s) => s.name !== name), { name, ...(url ? { url } : {}), cases }]);
  suiteNameEl.value = "";
  suiteUrlEl.value = "";
  suiteCasesEl.value = "";
});

// Project profiles.
let profiles: Profile[] = [];
const profileNameEl = $<HTMLInputElement>("profile-name");

/** Saves and redraws the project profiles. */
function storeProfiles(list: Profile[]): void {
  profiles = list;
  renderProfiles();
  store({ profiles: list });
}

/** Draws the project profiles. */
function renderProfiles(): void {
  $("profile-list").replaceChildren(
    ...profiles.map((p) =>
      entry(p.name, [p.folder, p.agent, p.allowlist.join(", ")].filter(Boolean).join(" · "), () =>
        removeWithUndo(
          p.name,
          () => storeProfiles(profiles.filter((q) => q.name !== p.name)),
          () => storeProfiles(saveProfile(profiles, p)),
        ),
      ),
    ),
  );
}

$<HTMLFormElement>("profile-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = profileNameEl.value.trim();
  fieldError(profileNameEl, name ? "" : t("prompts.noText"));
  if (!name) return;
  void chrome.storage.local.get(["folder", "agent", "contextTier", "browserOnly"]).then((r) => {
    storeProfiles(
      saveProfile(profiles, {
        name,
        folder: String(r.folder ?? ""),
        agent: String(r.agent ?? ""),
        contextTier: String(r.contextTier ?? ""),
        browserOnly: r.browserOnly === true,
        allowlist: perm.allowlist,
      }),
    );
    profileNameEl.value = "";
  });
});

// Export and import.
const currentBackup = (): Backup => ({
  savedPrompts,
  instructions,
  allowlist: perm.allowlist,
  blocklist: perm.blocklist ?? [],
  qaSuites: suites,
  profiles,
  theme,
  lang: getLang(),
});
const importDialogEl = $<HTMLDialogElement>("import-dialog");
const importErrorEl = $("import-error");
const fileEl = $<HTMLInputElement>("settings-file");
let pendingImport: Backup | undefined;

/** Nothing is applied before the user confirms what the file adds (it can allow sites and add instructions). */
async function importSettings(file: File): Promise<void> {
  pendingImport = parseBackup(await file.text());
  importErrorEl.hidden = !!pendingImport;
  importErrorEl.textContent = pendingImport ? "" : t("backup.invalid");
  if (!pendingImport) return;
  /** Items one per line, or a dash when there are none. */
  const lines = (items: string[]) => (items.length ? `\n${items.join("\n")}` : "—");
  $("import-summary").textContent = t("backup.confirm", {
    prompts: lines(pendingImport.savedPrompts.map((p) => `/${p.name}: ${p.text}`)),
    sites: lines(pendingImport.instructions.sites.map((s) => `${s.host}: ${s.text}`)),
    allowed: pendingImport.allowlist.join(", ") || "—",
    excluded: pendingImport.blocklist.join(", ") || "—",
    global: pendingImport.instructions.global || "—",
    // Suite cases become prompts and profiles allow sites: all of it is shown.
    suites: lines(
      pendingImport.qaSuites.map((s) => `${s.name}${s.url ? ` (${s.url})` : ""}: ${s.cases.map((c) => `${c.action} => ${c.expected}`).join("; ")}`),
    ),
    profiles: lines(
      pendingImport.profiles.map(
        (p) =>
          `${p.name}: ${[p.folder, p.agent, p.allowlist.join(", "), t(p.browserOnly ? "backup.browserOnly" : "backup.allTools")].filter(Boolean).join(" · ")}`,
      ),
    ),
  });
  importDialogEl.showModal();
}

$("import-confirm").onclick = () => {
  const backup = pendingImport;
  pendingImport = undefined;
  importDialogEl.close();
  if (!backup) return;
  const merged = mergeBackup({ savedPrompts, instructions, perm, qaSuites: suites, profiles }, backup);
  store({ ...merged, ...(backup.theme ? { theme: backup.theme } : {}), ...(backup.lang ? { lang: backup.lang } : {}) });
};
$("import-cancel").onclick = () => importDialogEl.close();
$("settings-export").onclick = () => download("copilot-settings.json", exportBackup(currentBackup()), "application/json");
$("settings-import").onclick = () => fileEl.click();
fileEl.onchange = () => {
  const [file] = fileEl.files ?? [];
  fileEl.value = "";
  if (file) void importSettings(file);
};

// Appearance.
const schemeEl = $<HTMLSelectElement>("scheme");
const contrastEl = $<HTMLInputElement>("contrast");
const themesEl = $<HTMLFieldSetElement>("themes");
const customColorsEl = $("custom-colors");
const colorFromEl = $<HTMLInputElement>("color-from");
const colorToEl = $<HTMLInputElement>("color-to");

/** Applies a theme and reflects it in the controls. */
function setTheme(next: ThemeSettings): void {
  theme = next;
  applyTheme(document.documentElement, next);
  schemeEl.value = next.scheme;
  contrastEl.checked = !!next.contrast;
  for (const r of themesEl.querySelectorAll<HTMLInputElement>("input")) r.checked = r.value === next.preset;
  themesEl.hidden = !!next.contrast;
  customColorsEl.hidden = !!next.contrast || next.preset !== "custom";
  colorFromEl.value = next.custom.from;
  colorToEl.value = next.custom.to;
}

/** Applies and stores a theme. */
const saveTheme = (next: ThemeSettings) => {
  setTheme(next);
  store({ theme: next });
};
schemeEl.onchange = () => saveTheme({ ...theme, scheme: schemeEl.value as Scheme });
contrastEl.onchange = () => saveTheme({ ...theme, contrast: contrastEl.checked });
themesEl.onchange = (e) => saveTheme({ ...theme, preset: (e.target as HTMLInputElement).value });
customColorsEl.oninput = () => saveTheme({ ...theme, custom: { from: colorFromEl.value, to: colorToEl.value } });

// Activity log.
const ACTIVITY_ICON: Record<ActivityEntry["status"], string> = { done: "✔", denied: "⛔", error: "✖" };
const activityErrorsEl = $<HTMLInputElement>("activity-errors");

/** Draws the activity log, optionally only what did not succeed. */
function renderActivity(): void {
  const shown = activityErrorsEl.checked ? activityLog.filter((e) => e.status !== "done") : activityLog;
  $("activity-empty").hidden = shown.length > 0;
  $("activity-log").replaceChildren(
    ...shown
      .slice()
      .reverse()
      .map((e) => {
        const li = document.createElement("li");
        li.dataset.status = e.status;
        const time = document.createElement("time");
        time.dateTime = new Date(e.at).toISOString();
        time.textContent = new Date(e.at).toLocaleTimeString(getLang(), { hour: "2-digit", minute: "2-digit" });
        li.append(time, ` ${ACTIVITY_ICON[e.status]} ${e.name}${e.host ? ` · ${e.host}` : ""}${e.detail ? ` — ${e.detail}` : ""}`);
        return li;
      }),
  );
}

activityErrorsEl.onchange = () => renderActivity();
$("activity-export").onclick = () => download("copilot-activity.json", `${JSON.stringify(activityLog, null, 2)}\n`, "application/json");
$("activity-clear").onclick = () => {
  const cleared = activityLog;
  if (cleared.length === 0) return;
  /** Replaces the activity log, on screen and in storage. */
  const set = (list: ActivityEntry[]) => {
    activityLog = list;
    renderActivity();
    store({ activityLog: list });
  };
  set([]);
  // Entries logged after clearing stay.
  undoToast(document.body, t("undo.log"), () => set([...cleared, ...activityLog]));
};

/** Translates the page into the chosen language. */
function applyLang(lang: Lang): void {
  setLang(lang);
  document.documentElement.lang = lang;
  langEl.value = lang;
  localize(document);
  renderSwatches(themesEl);
  setTheme(theme);
  renderSites();
  renderPrompts();
  renderInstructions();
  renderActivity();
}

/** Applies stored values, at start and whenever they change (panel, service worker or another tab). */
function apply(values: Record<string, unknown>): void {
  if ("perm" in values) perm = (values.perm as PermissionState | undefined) ?? DEFAULT_PERMISSIONS;
  if ("qaSuites" in values) {
    suites = (values.qaSuites as QaSuite[] | undefined) ?? [];
    renderSuites();
  }
  if ("profiles" in values) {
    profiles = (values.profiles as Profile[] | undefined) ?? [];
    renderProfiles();
  }
  if ("savedPrompts" in values) savedPrompts = (values.savedPrompts as SavedPrompt[] | undefined) ?? [];
  if ("instructions" in values) instructions = (values.instructions as Instructions | undefined) ?? NO_INSTRUCTIONS;
  if ("activityLog" in values) activityLog = (values.activityLog as ActivityEntry[] | undefined) ?? [];
  if ("theme" in values) setTheme({ ...DEFAULT_THEME, ...(values.theme as Partial<ThemeSettings> | undefined) });
  if ("debug" in values) debugEl.checked = values.debug === true;
  if ("browserOnly" in values) browserOnlyEl.checked = values.browserOnly === true;
  if ("errorBadge" in values) errorBadgeEl.checked = values.errorBadge === true;
  if ("scripts" in values) scriptsEl.checked = values.scripts === true;
  if ("selectionButton" in values) selectionEl.checked = values.selectionButton !== false;
  if ("lang" in values) applyLang(resolveLang(values.lang));
  else {
    renderSites();
    renderPrompts();
    renderInstructions();
    renderActivity();
  }
}

const KEYS = [
  "perm",
  "savedPrompts",
  "instructions",
  "activityLog",
  "theme",
  "debug",
  "selectionButton",
  "lang",
  "browserOnly",
  "errorBadge",
  "scripts",
  "qaSuites",
  "profiles",
];
renderSwatches(themesEl);
setTheme(theme);
selectionEl.checked = true;
void chrome.storage.local.get(KEYS).then((r) => apply({ lang: undefined, ...r }));
chrome.storage.onChanged.addListener((changes) => apply(Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.newValue]))));
