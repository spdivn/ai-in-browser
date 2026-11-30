// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { answerText, questionCard } from "../extension/src/sidepanel/question-card";
import { parseQuestion } from "../shared/questions";

const params = (properties: Record<string, unknown>, required?: string[]) => ({
  mode: "form",
  message: "Quale?",
  requestedSchema: { type: "object", properties, ...(required ? { required } : {}) },
});

describe("questions", () => {
  it("reads every kind of field", () => {
    const q = parseQuestion(
      params(
        {
          a: { type: "string", enum: ["x", "y"], enumNames: ["Ics", "Ipsilon"] },
          b: { type: "array", items: { anyOf: [{ const: "m", title: "Emme" }] } },
          c: { type: "boolean", default: true },
          d: { type: "integer", title: "Quanti" },
          e: { type: "string", format: "uri" },
          f: { oneOf: [{ const: "1", title: "Uno" }] },
        },
        ["a"],
      ),
    )!;
    expect(q.fields.map((f) => f.type)).toEqual(["choice", "multi", "boolean", "integer", "text", "choice"]);
    expect(q.fields[0]).toMatchObject({
      required: true,
      options: [
        { value: "x", label: "Ics" },
        { value: "y", label: "Ipsilon" },
      ],
    });
    expect(q.fields[3]).toMatchObject({ label: "Quanti", required: false });
    expect(q.fields[4]!.format).toBe("url");
    expect(parseQuestion({ mode: "url", url: "https://a.it" })).toBeUndefined();
  });

  it("answers a single choice with one click, and can be skipped", () => {
    const q = parseQuestion(params({ city: { type: "string", enum: ["Roma", "Napoli"] } }))!;
    const onAnswer = vi.fn();
    const buttons = [...questionCard("q1", q, onAnswer).querySelectorAll("button")];
    buttons[1]!.click();
    expect(onAnswer).toHaveBeenLastCalledWith({ action: "accept", content: { city: "Napoli" } });
    buttons.at(-1)!.click();
    expect(onAnswer).toHaveBeenLastCalledWith({ action: "decline" });
  });

  it("collects a form, holding back until the required fields are filled", () => {
    const q = parseQuestion(params({ tags: { type: "array", items: { enum: ["a", "b"] } }, n: { type: "number" } }, ["tags"]))!;
    const onAnswer = vi.fn();
    const form = questionCard("q2", q, onAnswer).querySelector("form")!;
    const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
    submit();
    expect(onAnswer).not.toHaveBeenCalled();
    form.querySelector<HTMLInputElement>('input[value="b"]')!.checked = true;
    form.querySelector<HTMLInputElement>('input[type="number"]')!.value = "2.5";
    submit();
    expect(onAnswer).toHaveBeenCalledWith({ action: "accept", content: { tags: ["b"], n: 2.5 } });
    expect(answerText(q, onAnswer.mock.calls[0]![0])).toBe("tags: b · n: 2.5");
  });
});
