import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toMcpResult, zodShape } from "../host/src/mcp-helpers";
import { toolByName } from "../shared/tools";

describe("zodShape", () => {
  it("builds required string params", () => {
    const schema = z.object(zodShape(toolByName("browser_type")!));
    expect(schema.parse({ ref: "e1", text: "ciao" })).toEqual({ ref: "e1", text: "ciao" });
    expect(() => schema.parse({ ref: "e1" })).toThrow();
  });

  it("builds numbers, enums and optionals", () => {
    expect(z.object(zodShape(toolByName("browser_tab_select")!)).parse({ tabId: 3 })).toEqual({ tabId: 3 });
    const scroll = z.object(zodShape(toolByName("browser_scroll")!));
    expect(scroll.parse({})).toEqual({});
    expect(() => scroll.parse({ direction: "sideways" })).toThrow();
  });

  it("builds arrays of objects", () => {
    const form = z.object(zodShape(toolByName("browser_fill_form")!));
    const fields = [{ ref: "e1", value: "Ivan" }];
    expect(form.parse({ fields })).toEqual({ fields });
    expect(() => form.parse({ fields: [] })).toThrow();
    expect(() => form.parse({ fields: [{ ref: "e1" }] })).toThrow();
  });
});

describe("toMcpResult", () => {
  it("maps success and error results", () => {
    expect(toMcpResult({ ok: true, content: [{ type: "text", text: "x" }] })).toEqual({ content: [{ type: "text", text: "x" }] });
    expect(toMcpResult({ ok: false, error: "no" })).toEqual({ content: [{ type: "text", text: "no" }], isError: true });
  });
});
