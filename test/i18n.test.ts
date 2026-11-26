import { afterEach, describe, expect, it } from "vitest";
import { resolveLang, setLang, t } from "../extension/src/i18n";
import { describeAction } from "../extension/src/background/permissions";
import { overlayView } from "../extension/src/background/overlay-labels";

describe("i18n", () => {
  afterEach(() => setLang("it"));

  it("uses the saved language, else Italian only for Italian browsers", () => {
    expect(resolveLang("en", "it-IT")).toBe("en");
    expect(resolveLang(undefined, "it-IT")).toBe("it");
    expect(resolveLang(undefined, "en-US")).toBe("en");
    expect(resolveLang("fr", "de-DE")).toBe("en");
  });

  it("fills placeholders and follows the current language, also in the service worker texts", () => {
    expect(t("image.max", { n: 5 })).toBe("Puoi allegare al massimo 5 immagini per messaggio.");
    expect(describeAction("browser_navigate", { url: "https://a.it" }, undefined)).toBe("Navigare a https://a.it");
    setLang("en");
    expect(t("image.max", { n: 5 })).toBe("You can attach up to 5 images per message.");
    expect(describeAction("browser_navigate", { url: "https://a.it" }, undefined)).toBe("Go to https://a.it");
    expect(overlayView("browser_scroll", { direction: "up" })?.label).toBe("Scrolling up");
  });
});
