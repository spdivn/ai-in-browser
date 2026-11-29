import { describe, expect, it } from "vitest";
import { testFile, testLines, type Located } from "../extension/src/background/recording";

const found: Located = new Map([
  ["e1", { locator: 'page.getByLabel("Nome")', secret: false, select: false }],
  ["e2", { locator: 'page.getByLabel("Password")', secret: true, select: false }],
  ["e3", { locator: 'page.locator("select")', secret: false, select: true }],
]);

describe("Playwright export", () => {
  it("repeats the recorded calls, without writing passwords", () => {
    const lines = [
      ...testLines(
        "browser_fill_form",
        {
          fields: [
            { ref: "e1", value: 'Ada "A"' },
            { ref: "e2", value: "hunter2" },
            { ref: "e3", value: "b" },
          ],
        },
        found,
      ),
      ...testLines("browser_click", { ref: "e9" }, found),
      ...testLines("browser_wait_for", { text: "Fatto", state: "gone" }, found),
    ];
    const file = testFile(lines, "https://a.it/form");
    expect(file).toContain('await page.goto("https://a.it/form");');
    expect(file).toContain('await page.getByLabel("Nome").fill("Ada \\"A\\"");');
    expect(file).toContain('await page.getByLabel("Password").fill(process.env.TEST_PASSWORD!);');
    expect(file).not.toContain("hunter2");
    expect(file).toContain('selectOption("b")');
    expect(file).toContain("// TODO: browser_click sull'elemento e9");
    expect(file).toContain("toBeHidden");
  });

  it("does not add a second goto when the first step navigates", () => {
    expect(testFile(testLines("browser_navigate", { url: "https://b.it" }, found), "https://a.it").match(/goto/g)).toHaveLength(1);
  });
});
