import { z } from "zod";
import type { ToolContent, ToolResult } from "../../shared/protocol";
import type { ParamSpec, ToolSpec } from "../../shared/tools";

/** Turns our parameter descriptions into the zod schemas the MCP SDK expects. */
function shapeOf(params: Record<string, ParamSpec>): Record<string, z.ZodTypeAny> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, p] of Object.entries(params)) {
    let s: z.ZodTypeAny = p.enum
      ? z.enum(p.enum as [string, ...string[]])
      : p.type === "number"
        ? z.number()
        : p.type === "array"
          ? z.array(z.object(shapeOf(p.items ?? {}))).min(1)
          : z.string();
    s = s.describe(p.description);
    if (p.optional) s = s.optional();
    shape[key] = s;
  }
  return shape;
}

/** The input schema of one tool. */
export function zodShape(spec: ToolSpec): Record<string, z.ZodTypeAny> {
  return shapeOf(spec.params);
}

/** Converts a tool result into the MCP answer format, flagging errors. */
export function toMcpResult(r: ToolResult): { content: ToolContent[]; isError?: true } {
  return r.ok ? { content: r.content } : { content: [{ type: "text", text: r.error }], isError: true };
}
