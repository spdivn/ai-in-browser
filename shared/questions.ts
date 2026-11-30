/** Structured questions Copilot asks through ACP elicitation (its `ask_user` tool), reduced to what the panel draws. */
export interface QuestionOption {
  value: string;
  label: string;
}

export interface QuestionField {
  name: string;
  label: string;
  description?: string;
  type: "text" | "number" | "integer" | "boolean" | "choice" | "multi";
  /** For "choice" and "multi". */
  options?: QuestionOption[];
  /** The input type a text field asks for. */
  format?: "email" | "url" | "date";
  required: boolean;
  default?: string | number | boolean | string[];
}

export interface Question {
  message: string;
  fields: QuestionField[];
}

export type AnswerValue = string | number | boolean | string[];

export interface QuestionAnswer {
  action: "accept" | "decline" | "cancel";
  content?: Record<string, AnswerValue>;
}

/** The value if it is a non-empty string. */
const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** The choices of a schema: `enum` (with optional `enumNames`) or `oneOf`/`anyOf` of constants. */
function optionsOf(schema: any): QuestionOption[] | undefined {
  if (Array.isArray(schema?.enum)) {
    return schema.enum.map((v: unknown, i: number) => ({ value: String(v), label: String(schema.enumNames?.[i] ?? v) }));
  }
  const list = schema?.oneOf ?? schema?.anyOf;
  if (!Array.isArray(list)) return undefined;
  const options = list.filter((o) => o?.const !== undefined).map((o) => ({ value: String(o.const), label: String(o.title ?? o.const) }));
  return options.length ? options : undefined;
}

/** Converts one property of a question's JSON schema into the form field to draw. */
function fieldOf(name: string, schema: any, required: boolean): QuestionField {
  const multi = schema?.type === "array";
  const options = optionsOf(multi ? schema.items : schema);
  const type = multi && options ? "multi" : options ? "choice" : ["number", "integer", "boolean"].includes(schema?.type) ? schema.type : "text";
  const description = text(schema?.description);
  const format = type === "text" && ["email", "uri", "date"].includes(schema?.format) ? schema.format : undefined;
  return {
    name,
    label: text(schema?.title) ?? name,
    ...(description ? { description } : {}),
    type,
    ...(options ? { options } : {}),
    ...(format ? { format: format === "uri" ? "url" : format } : {}),
    required,
    ...(schema?.default !== undefined ? { default: schema.default } : {}),
  };
}

/** The question in the parameters of an `elicitation/create` request; undefined when it is not a form. */
export function parseQuestion(params: any): Question | undefined {
  const properties = params?.requestedSchema?.properties;
  if ((params?.mode ?? "form") !== "form" || !properties || typeof properties !== "object") return undefined;
  const required: unknown = params.requestedSchema.required;
  return {
    message: String(params.message ?? ""),
    fields: Object.entries(properties).map(([name, schema]) => fieldOf(name, schema, Array.isArray(required) && required.includes(name))),
  };
}
