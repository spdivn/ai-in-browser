import { describe, expect, it, vi } from "vitest";
import { bugReport } from "../extension/src/background/bug-report";
import { textBodies, toHar } from "../extension/src/background/har";
import { redactPersonal, redactText } from "../extension/src/background/redact";

// Built here so that no secret scanner mistakes the test for a leak.
const TOKENS = [
  `ghp_${"a1B2".repeat(9)}`,
  `github_pat_${"a1_".repeat(10)}`,
  `AKIA${"ABCD1234".repeat(2)}`,
  `sk-proj-${"a1b2".repeat(8)}`,
  `AIza${"a1B2".repeat(9)}`,
  `xoxb-${"1234-".repeat(3)}abcd`,
];

const entry = (n: number, over: Record<string, unknown> = {}) => ({
  n,
  id: `r${n}`,
  loader: "l",
  method: "GET",
  url: "https://a.it/",
  type: "XHR",
  status: "200",
  mimeType: "application/json",
  ...over,
});

describe("tokens recognised by their shape", () => {
  it("are redacted anywhere, without eating look-alike words", () => {
    for (const token of TOKENS) expect(redactText(`x ${token} y`), token).toBe("x [redacted] y");
    const innocent = "task-list-with-a-very-long-class-name-here sk-skeleton-loading-placeholder";
    expect(redactText(innocent)).toBe(innocent);
  });
});

describe("personal data in exported files", () => {
  it("hides emails, card numbers, IBANs and what inputs hold", () => {
    const out = redactPersonal('mario.rossi@example.it q=a%40b.com 4111 1111 1111 1111 IT60X0542811101000000123456 <input name="n" value="Mario">');
    expect(out).toBe('[email] q=[email] [card] [iban] <input name="n" value="[redacted]">');
  });

  it("leaves what only looks like them", () => {
    const innocent = "logo@2x.png react@18.3.1 1700000000000 4111111111111112 IT00X0542811101000000123456 <li value=3>";
    expect(redactPersonal(innocent)).toBe(innocent);
  });

  it("applies to the bug report, not to the picture", () => {
    const report = bugReport({
      url: "https://a.it/?u=mario@a.it",
      title: "Ordine di mario@a.it",
      at: new Date(0),
      userAgent: "UA",
      console: ["[log] mario@a.it"],
      network: [],
      steps: 'await page.fill("#e", "mario@a.it");',
      screenshot: "data:image/png;base64,AAAA",
    });
    expect(report).not.toContain("mario@");
    expect(report).toContain("data:image/png;base64,AAAA");
  });
});

describe("response bodies in the HAR", () => {
  it("reads only successful text responses", async () => {
    const get = vi.fn(async (id: string) => (id === "r1" ? { body: '{"token":"SEGRETO","mail":"a@b.it"}' } : { body: "AAAA", base64Encoded: true }));
    const bodies = await textBodies([entry(1), entry(2, { mimeType: "image/png" }), entry(3, { status: "302" }), entry(4, { mimeType: "text/html" })], get);
    expect(get.mock.calls.map((c) => c[0])).toEqual(["r1", "r4"]);
    expect([...bodies.keys()]).toEqual([1]);
    const text = toHar([entry(1)], "1", bodies);
    expect(text).not.toContain("SEGRETO");
    expect(text).not.toContain("a@b.it");
    expect(JSON.parse(text).log.entries[0].response.content.text).toBe('{"token":"[redacted]","mail":"[email]"}');
  });

  it("caps each body and all of them together, and survives one that is gone", async () => {
    const entries = Array.from({ length: 150 }, (_, i) => entry(i + 1));
    const get = vi.fn(async (id: string) => {
      if (id === "r1") throw new Error("evicted");
      return { body: "x".repeat(80_000) };
    });
    const bodies = await textBodies(entries, get);
    expect(bodies.get(2)!.length).toBe(50_000);
    expect([...bodies.values()].reduce((n, b) => n + b.length, 0)).toBe(5_000_000);
    expect(bodies.has(1)).toBe(false);
  });
});
