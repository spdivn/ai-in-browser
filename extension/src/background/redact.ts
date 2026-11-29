// Console messages and request URLs often carry credentials (OAuth codes, signed URLs, API keys):
// they are redacted before reaching the model.

const SECRET_PARAM =
  /^(?:.*[_-])?(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|key|auth|authorization|session|session[_-]?id|sid|sig|signature|credential|jwt|code)$/i;
const REDACTED = "[redatto]";

function paramName(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

/** Replaces the values of secret-like query and fragment parameters. */
export function redactUrl(url: string): string {
  const start = url.search(/[?#]/);
  if (start < 0) return url;
  const tail = url
    .slice(start)
    .replace(/([?&#;])([^=&#;]+)=([^&#;]*)/g, (m, sep: string, name: string, value: string) =>
      value && SECRET_PARAM.test(paramName(name)) ? `${sep}${name}=${REDACTED}` : m,
    );
  return url.slice(0, start) + tail;
}

/** Redacts URLs (as above), JWTs and bearer tokens anywhere in a text. */
export function redactText(text: string): string {
  return text
    .replace(/\bhttps?:\/\/[^\s"'<>`]+/g, redactUrl)
    .replace(/\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]{4,}/g, "[JWT redatto]")
    .replace(/\b(Bearer)\s+[\w.~+/-]+=*/gi, `$1 ${REDACTED}`);
}

const SECRET_HEADER = /authorization|cookie|token|secret|api[-_]?key|session|csrf|xsrf|credential|password/i;
export const isSecretName = (name: string): boolean => SECRET_PARAM.test(name) || SECRET_HEADER.test(name);

export function redactHeaders(headers: Record<string, unknown> | undefined): string[] {
  return Object.entries(headers ?? {}).map(([k, v]) => `  ${k}: ${SECRET_HEADER.test(k) ? REDACTED : redactText(String(v)).slice(0, 500)}`);
}

/** Like redactText, plus secret-named JSON and form fields. */
export function redactBody(body: string): string {
  const json = body.replace(/"([^"\\]{1,60})"(\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?)/g, (m, name: string, sep: string) =>
    isSecretName(name) ? `"${name}"${sep}"${REDACTED}"` : m,
  );
  const form = json.replace(/(^|&)([^=&\s{}"]{1,60})=([^&\s]*)/g, (m, sep: string, name: string, value: string) =>
    value && isSecretName(paramName(name)) ? `${sep}${name}=${REDACTED}` : m,
  );
  return redactText(form);
}
