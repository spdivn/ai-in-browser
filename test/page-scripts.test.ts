// @vitest-environment happy-dom
import fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clickRef, findElements, getPageText, readPage, scrollPage, typeRef } from "../extension/src/background/page-scripts";

beforeEach(() => {
  const html = fs.readFileSync("test/fixtures/form.html", "utf8");
  document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>/i, "").replace(/<\/html>\s*$/i, "");
});

describe("readPage", () => {
  it("lists headings and visible interactive elements with refs", () => {
    const out = readPage();
    expect(out).toContain('h1 "Contatti"');
    expect(out).toContain('[e1] textbox "Nome"');
    expect(out).toContain('[e2] textbox "Messaggio"');
    expect(out).toMatch(/\[e3\] checkbox "Newsletter" checked/);
    expect(out).toContain('value="••••"');
    expect(out).not.toContain("segreto");
    expect(out).toMatch(/\[e\d+\] button "Invia"/);
    expect(out).toMatch(/\[e\d+\] link "Esempio" -> https:\/\/example.com\//);
    expect(out).not.toContain("Nascosto");
  });

  it("renumbers refs on each call", () => {
    readPage();
    readPage();
    expect(document.querySelectorAll('[data-cib-ref="e1"]').length).toBe(1);
  });
});

describe("actions", () => {
  it("types into inputs and fires input/change", () => {
    readPage();
    const input = document.getElementById("name") as HTMLInputElement;
    const onInput = vi.fn();
    input.addEventListener("input", onInput);
    expect(typeRef("e1", "Ivan")).toEqual({ ok: true, text: "Testo inserito in e1." });
    expect(input.value).toBe("Ivan");
    expect(onInput).toHaveBeenCalled();
  });

  it("clicks elements by ref", () => {
    readPage();
    const onClick = vi.fn();
    document.getElementById("name")!.addEventListener("click", onClick);
    expect(clickRef("e1").ok).toBe(true);
    expect(onClick).toHaveBeenCalled();
  });

  it("rejects unknown or malformed refs", () => {
    readPage();
    expect(clickRef("e999")).toEqual({ ok: false, error: "Elemento e999 non trovato: richiama browser_read_page." });
    expect(clickRef('e1"]')).toEqual({ ok: false, error: 'Ref non valido: e1"]' });
    expect(typeRef("x", "a").ok).toBe(false);
  });

  it("scrolls by direction", () => {
    expect(scrollPage("down").ok).toBe(true);
  });
});

describe("findElements and getPageText", () => {
  it("finds by text and assigns new refs", () => {
    const out = findElements("Invia");
    expect(out).toMatch(/^\[e\d+\] button "Invia"$/);
  });

  it("finds by CSS selector", () => {
    expect(findElements("#out")).toMatch(/\[e\d+\] p ""/);
  });

  it("reports no matches", () => {
    expect(findElements("zzz-nessuno")).toBe("Nessun elemento trovato per: zzz-nessuno");
  });

  it("returns page text", () => {
    const r = getPageText();
    expect(r.title).toBe("Fixture form");
    expect(r.text).toContain("Contatti");
  });
});
