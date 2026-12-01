import { t } from "../i18n";

// Console messages and request URLs often carry credentials (OAuth codes, signed URLs, API keys):
// they are redacted before reaching the model.

const SECRET_PARAM =
  /^(?:.*[_-])?(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|key|auth|authorization|session|session[_-]?id|sid|sig|signature|credential|jwt|code)$/i;
/** The marker that replaces a secret, in the current language. */
const redacted = (): string => t("bg.redacted");

/** Decodes a query parameter name, keeping it as it is when malformed. */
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
      value && SECRET_PARAM.test(paramName(name)) ? `${sep}${name}=${redacted()}` : m,
    );
  return url.slice(0, start) + tail;
}

/** Keys whose shape gives them away: GitHub, AWS, Google, Slack and "sk-" keys (those only with a digit, unlike CSS classes). */
const KNOWN_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{22,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35,}|xox[abposr]-[\w-]{10,}|sk-(?=[\w-]*\d)[\w-]{20,})/g;

/** Redacts URLs (as above), JWTs, bearer tokens and known key formats anywhere in a text. */
export function redactText(text: string): string {
  return text
    .replace(/\bhttps?:\/\/[^\s"'<>`]+/g, redactUrl)
    .replace(/\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]{4,}/g, t("bg.redactedJwt"))
    .replace(/\b(Bearer)\s+[\w.~+/-]+=*/gi, `$1 ${redacted()}`)
    .replace(KNOWN_TOKEN, redacted());
}

/** Luhn check digit: tells a card number from any other long number. */
function isCard(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]) * (i % 2 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 === 0;
}

/** The ISO 13616 mod-97 check of an IBAN. */
function isIban(iban: string): boolean {
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const char of moved) {
    const value = parseInt(char, 36);
    rest = (rest * (value > 9 ? 100 : 10) + value) % 97;
  }
  return rest === 1;
}

/**
 * For files meant to leave the machine (HAR, bug report): hides emails, card numbers, IBANs and what HTML
 * inputs hold. Not applied to what the model reads, which often has to check exactly those values.
 */
export function redactPersonal(text: string): string {
  return (
    text
      // "logo@2x.png" is a file name, not an address. The lookbehind keeps long words from costing quadratic time.
      .replace(/(?<![\w.+-])[\w.+-]+(?:@|%40)(?:[\w-]+\.)+[A-Za-z]{2,}/g, (m) => (/\.(?:png|jpe?g|gif|svg|webp|avif|css|js)$/i.test(m) ? m : "[email]"))
      .replace(/\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,3})?)\b/g, (m) => (isIban(m.replace(/ /g, "")) ? "[iban]" : m))
      // Cards start with 3 to 6, which keeps millisecond timestamps out.
      .replace(/\b[3-6](?:[ -]?\d){12,18}\b/g, (m) => (isCard(m.replace(/[ -]/g, "")) ? t("bg.redactedCard") : m))
      .replace(/(<input\b[^>]*?\svalue\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, `$1"${redacted()}"`)
      .replace(/(<textarea\b[^>]*>)[\s\S]*?(?=<\/textarea>)/gi, `$1${redacted()}`)
  );
}

const SECRET_HEADER = /authorization|cookie|token|secret|api[-_]?key|session|csrf|xsrf|credential|password/i;
/** Whether a field or key name suggests it holds a secret. */
export const isSecretName = (name: string): boolean => SECRET_PARAM.test(name) || SECRET_HEADER.test(name);

/** Headers as name and value pairs, with secret ones hidden. */
export function headerPairs(headers: Record<string, unknown> | undefined): { name: string; value: string }[] {
  return Object.entries(headers ?? {}).map(([name, v]) => {
    // A redirect target may be relative: redactText only sees absolute URLs.
    const value = /^location$/i.test(name) ? redactUrl(String(v)) : String(v);
    return { name, value: SECRET_HEADER.test(name) ? redacted() : redactText(value).slice(0, 500) };
  });
}

/** Redacted headers as indented lines. */
export const redactHeaders = (headers: Record<string, unknown> | undefined): string[] => headerPairs(headers).map((h) => `  ${h.name}: ${h.value}`);

/** A multipart field: its headers, then the value up to the next boundary. */
const PART = /(Content-Disposition:[^\r\n]*\bname="([^"]*)"[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n)([\s\S]*?)(?=\r?\n--)/gi;

/** Like redactText, plus secret-named JSON, form and multipart fields. */
export function redactBody(body: string): string {
  const json = body.replace(/"([^"\\]{1,60})"(\s*:\s*)("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?)/g, (m, name: string, sep: string) =>
    isSecretName(name) ? `"${name}"${sep}"${redacted()}"` : m,
  );
  const form = json.replace(/(^|&)([^=&\s{}"]{1,60})=([^&\s]*)/g, (m, sep: string, name: string, value: string) =>
    value && isSecretName(paramName(name)) ? `${sep}${name}=${redacted()}` : m,
  );
  return redactText(form.replace(PART, (m, head: string, name: string) => (isSecretName(name) ? `${head}${redacted()}` : m)));
}
