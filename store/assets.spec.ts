// Chrome Web Store images (`npm run store-assets`): the real extension driven by the fake Copilot in demo mode
// on a sample shop, composed as the browser would show it (page on the left, side panel on the right).
import type { Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { expect, root, tabIdOf, test } from "../e2e/fixtures";

const SHOP = "https://shop.example.com/aria-one";
const OUT = path.join(root, "store", "assets");
const demoFile = path.join(root, "store", ".demo.json");
process.env.FAKE_COPILOT_DEMO = demoFile;

const ROBOT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 6.4V4" /><circle cx="12" cy="2.8" r="1.3" fill="currentColor" stroke="none" />
  <path d="M2.4 11.6v3.8M21.6 11.6v3.8" /><rect x="4.2" y="6.6" width="15.6" height="12.9" rx="4.6" />
  <g fill="currentColor" stroke="none"><rect x="7.4" y="10.2" width="3.3" height="4.3" rx="1.65" /><rect x="13.3" y="10.2" width="3.3" height="4.3" rx="1.65" /></g>
  <path d="M10 16.9h4" /></svg>`;

type Lang = "it" | "en";
interface Demo {
  prompt: string;
  steps: { tool: string; args?: Record<string, unknown>; as?: string }[];
  answer: string;
}

/** The texts of each scenario, per language. */
function scenarios(lang: Lang, tabId: number): Record<"summary" | "cart" | "audit" | "test", Demo> {
  const select = { tool: "browser_tab_select", args: { tabId } };
  const it = lang === "it";
  return {
    summary: {
      prompt: it ? "Riassumi questa pagina e dimmi se conviene" : "Summarize this page: is it a good deal?",
      steps: [select, { tool: "browser_get_page_text" }, { tool: "browser_get_tables" }],
      answer: it
        ? "**Aria One**, cuffie over-ear con cancellazione del rumore, a **€ 149** invece di € 199 (−25%).\n\n| Aspetto | Voto | Nota |\n| --- | --- | --- |\n| Audio | 4,7 | bassi pieni, voci chiare |\n| Comfort | 4,1 | scaldano dopo 2–3 ore |\n| Microfono | 3,6 | debole all'aperto |\n\n**Conviene** se ti servono soprattutto per ascoltare musica: 40 ore di autonomia, spedizione e reso gratuiti. Se fai molte chiamate all'aperto, il microfono è il punto debole."
        : "**Aria One**, over-ear noise-cancelling headphones, at **€149** instead of €199 (−25%).\n\n| Aspect | Score | Note |\n| --- | --- | --- |\n| Sound | 4.7 | full bass, clear vocals |\n| Comfort | 4.1 | warm after 2–3 hours |\n| Microphone | 3.6 | weak outdoors |\n\n**Worth it** if you mostly listen to music: 40-hour battery, free shipping and returns. If you take many calls outdoors, the microphone is the weak spot.",
    },
    cart: {
      prompt: it ? "Aggiungile al carrello" : "Add them to the cart",
      steps: [select, { tool: "browser_find", args: { query: "Aggiungi al carrello" }, as: "buy" }, { tool: "browser_click", args: { ref: "$buy" } }],
      answer: it ? "Fatto: le Aria One sono nel carrello." : "Done: the Aria One are in your cart.",
    },
    audit: {
      prompt: it ? "Controlla l'accessibilità della pagina" : "Check this page's accessibility",
      steps: [select, { tool: "browser_audit", args: { full: "true" } }, { tool: "browser_accessibility" }],
      answer: it
        ? 'Ho trovato **3 problemi**:\n\n1. **Immagine senza `alt`** (`img[src="banner-estate.jpg"]`): gli screen reader leggono il nome del file.\n2. **Pulsante senza nome** (`button.secondary`, il cuore ♡): aggiungi `aria-label="Aggiungi ai preferiti"`.\n3. **Link senza `href`** nel menu: non si raggiungono con la tastiera.\n\nIl contrasto del testo è sufficiente ovunque (minimo 4,9:1). Vuoi che ti prepari la patch HTML?'
        : 'I found **3 issues**:\n\n1. **Image without `alt`** (`img[src="banner-estate.jpg"]`): screen readers read the file name.\n2. **Button without a name** (`button.secondary`, the ♡ heart): add `aria-label="Add to wishlist"`.\n3. **Links without `href`** in the menu: they cannot be reached with the keyboard.\n\nText contrast is enough everywhere (at least 4.9:1). Shall I write the HTML patch?',
    },
    test: {
      prompt: it ? "Verifica prezzo, sconto e che non ci siano errori in console" : "Check price, discount and that the console has no errors",
      steps: [
        select,
        { tool: "browser_assert", args: { text: "€ 149,00" } },
        { tool: "browser_assert", args: { text: "€ 199,00" } },
        { tool: "browser_console" },
      ],
      answer: it
        ? "Tutti i controlli sono passati:\n\n- ✅ Prezzo **€ 149,00** visibile\n- ✅ Prezzo pieno **€ 199,00** barrato\n- ✅ Console senza errori\n- ⚠️ Una richiesta fallita: `banner-estate.jpg` (404)\n\nVuoi che salvi questi passi come suite di QA da rieseguire?"
        : "All checks passed:\n\n- ✅ Price **€149.00** visible\n- ✅ Full price **€199.00** struck through\n- ✅ No console errors\n- ⚠️ One failed request: `banner-estate.jpg` (404)\n\nShall I save these steps as a QA suite to run again?",
    },
  };
}

/** Sends a demo prompt and waits for its answer (or, with `holdOnCard`, for its confirmation card). */
async function ask(panel: Page, demo: Demo, opts: { holdOnCard?: boolean } = {}): Promise<void> {
  fs.writeFileSync(demoFile, JSON.stringify({ [demo.prompt]: demo }));
  const answers = panel.locator("#messages .msg.agent");
  const before = await answers.count();
  await panel.locator("#input").fill(demo.prompt);
  await panel.locator("#input").press("Enter");
  if (opts.holdOnCard) {
    await expect(panel.locator("#requests .card:not(.leaving)")).toHaveCount(1, { timeout: 30_000 });
    await panel.waitForTimeout(800);
    return;
  }
  await expect(answers).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(answers.last()).toContainText(demo.answer.slice(0, 12).replace(/\*/g, ""));
  await panel.waitForTimeout(400);
}

/** Starts a new chat and waits for the old messages to go. */
async function newChat(panel: Page): Promise<void> {
  await panel.locator("#new-session").click();
  await expect(panel.locator("#messages .msg")).toHaveCount(0);
  await expect(panel.locator("#status")).toHaveText(/^(Pronto|Ready)$/);
}

/** Puts the page and the panel side by side in a 1280×800 image, as the browser shows them. */
async function compose(site: Page, panel: Page, file: string): Promise<void> {
  const [left, right] = await Promise.all([site.screenshot(), panel.screenshot()]);
  const canvas = await site.context().newPage();
  await canvas.setViewportSize({ width: 1280, height: 800 });
  await canvas.setContent(
    `<body style="margin:0;display:flex;background:#fff"><img src="data:image/png;base64,${left.toString("base64")}" style="width:880px;height:800px">` +
      `<img src="data:image/png;base64,${right.toString("base64")}" style="width:399px;height:800px;border-left:1px solid #d0d4dc"></body>`,
  );
  await canvas.screenshot({ path: file });
  await canvas.close();
}

/** A promotional tile: the robot on the theme gradient, with the name and a tagline. */
async function promo(page: Page, lang: Lang, width: number, height: number, file: string): Promise<void> {
  const tagline = lang === "it" ? "GitHub Copilot CLI nel tuo browser" : "GitHub Copilot CLI in your browser";
  const big = width > 1000;
  const tagline2 = big ? tagline : tagline.replace(" CLI ", " CLI<br>");
  await page.setContent(`<html><body style="margin:0"><div style="width:${width}px;height:${height}px;display:flex;align-items:center;justify-content:center;gap:${big ? 48 : 20}px;
    background:linear-gradient(135deg,#6e40c9,#bf8bff);color:#fff;font-family:system-ui,'Segoe UI',Roboto,sans-serif">
    <div style="width:${big ? 220 : 92}px;height:${big ? 220 : 92}px;flex:none">${ROBOT}</div>
    <div><div style="font-size:${big ? 92 : 44}px;font-weight:800;letter-spacing:-0.02em;line-height:1">AI Pilot</div>
    <div style="font-size:${big ? 32 : 15}px;margin-top:${big ? 16 : 8}px;opacity:.95">${tagline2}</div>
    <div style="font-size:${big ? 18 : 10}px;margin-top:${big ? 18 : 10}px;opacity:.75">${lang === "it" ? "Non affiliato a GitHub" : "Not affiliated with GitHub"}</div></div></div></body></html>`);
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width, height } });
}

for (const lang of ["it", "en"] as const) {
  test(`store images (${lang})`, async ({ panel, ext }) => {
    test.setTimeout(180_000);
    const dir = path.join(OUT, lang);
    fs.mkdirSync(dir, { recursive: true });
    const shopHtml = fs.readFileSync(path.join(root, "store", "demo", "shop.html"), "utf8");
    await ext.context.route("https://shop.example.com/**", (route) =>
      route.request().url() === SHOP ? route.fulfill({ contentType: "text/html; charset=utf-8", body: shopHtml }) : route.fulfill({ status: 404, body: "" }),
    );
    await ext.sw.evaluate((l) => chrome.storage.local.set({ lang: l }), lang);
    const ui = panel.page;
    await ui.emulateMedia({ reducedMotion: "reduce" });
    await ui.setViewportSize({ width: 400, height: 800 });
    await expect(ui.locator("#status")).toHaveText(lang === "it" ? "Pronto" : "Ready");

    const site = await ext.context.newPage();
    await site.emulateMedia({ reducedMotion: "reduce" });
    await site.setViewportSize({ width: 880, height: 800 });
    await site.goto(SHOP);
    const s = scenarios(lang, await tabIdOf(ext.sw, SHOP));

    await ask(ui, s.summary);
    await compose(site, ui, path.join(dir, "screenshot-1-summary.png"));

    await ask(ui, s.cart, { holdOnCard: true });
    await compose(site, ui, path.join(dir, "screenshot-2-confirm.png"));
    await ui
      .locator("#requests .card:not(.leaving)")
      .getByRole("button", { name: lang === "it" ? "Consenti" : "Allow", exact: true })
      .click();
    await expect(ui.locator("#messages .msg.agent").last()).toContainText(s.cart.answer.slice(0, 5));

    await newChat(ui);
    await ask(ui, s.audit);
    await compose(site, ui, path.join(dir, "screenshot-3-audit.png"));

    await newChat(ui);
    await ask(ui, s.test);
    await compose(site, ui, path.join(dir, "screenshot-4-test.png"));

    const settings = await panel.openSettings("permissions");
    await settings.emulateMedia({ reducedMotion: "reduce" });
    await settings.setViewportSize({ width: 1280, height: 800 });
    await expect(settings.locator("#scripts")).toBeVisible();
    await settings.waitForTimeout(800);
    await settings.screenshot({ path: path.join(dir, "screenshot-5-permissions.png") });

    const tile = await ext.context.newPage();
    await tile.setViewportSize({ width: 1400, height: 800 });
    await promo(tile, lang, 440, 280, path.join(dir, "promo-small.png"));
    await promo(tile, lang, 1400, 560, path.join(dir, "promo-marquee.png"));
    if (lang === "en") await promo(tile, lang, 1280, 640, path.join(OUT, "social-preview.png"));
    await ext.context.unroute("https://shop.example.com/**");
    fs.rmSync(demoFile, { force: true });
  });
}
