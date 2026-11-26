import { z } from "zod";
import type { ToolContent, ToolResult } from "../../shared/protocol";
import type { ToolSpec } from "../../shared/tools";

export function zodShape(spec: ToolSpec): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, p] of Object.entries(spec.params)) {
    let s: z.ZodTypeAny = p.enum ? z.enum(p.enum as [string, ...string[]]) : p.type === "number" ? z.number() : z.string();
    s = s.describe(p.description);
    if (p.optional) s = s.optional();
    shape[key] = s;
  }
  return shape;
}

export function toMcpResult(r: ToolResult): { content: ToolContent[]; isError?: true } {
  return r.ok ? { content: r.content } : { content: [{ type: "text", text: r.error }], isError: true };
}
