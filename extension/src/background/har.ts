/** The recorded requests as a HAR 1.2 file, redacted and with the text response bodies. */
import type { NetworkEntry } from "./debugger";
import { headerPairs, redactBody, redactPersonal, redactText, redactUrl } from "./redact";

const MAX_BODY = 20_000;
const MAX_RESPONSE = 50_000;
const MAX_ALL_RESPONSES = 5_000_000;
const TEXTUAL = /^(?:text\/|application\/(?:json|xml|javascript|x-www-form-urlencoded|[\w.-]+\+(?:json|xml)))/i;

type Body = { body?: string; base64Encoded?: boolean };

/** The redacted bodies of the successful text responses, by request number. */
export async function textBodies(entries: readonly NetworkEntry[], get: (requestId: string) => Promise<Body>): Promise<Map<number, string>> {
  const bodies = new Map<number, string>();
  let room = MAX_ALL_RESPONSES;
  for (const r of entries) {
    if (room <= 0) break;
    // Redirects share their id with the final request, which owns the body.
    if (!/^2\d\d$/.test(r.status) || !TEXTUAL.test(r.mimeType ?? "")) continue;
    // The browser may have dropped it already.
    const got = await get(r.id).catch(() => undefined);
    if (!got?.body || got.base64Encoded) continue;
    // Redact before cutting: half a secret would not be recognised.
    const text = redactPersonal(redactBody(got.body)).slice(0, Math.min(MAX_RESPONSE, room));
    room -= text.length;
    bodies.set(r.n, text);
  }
  return bodies;
}

/** The value of a header, or an empty string. */
const headerValue = (headers: { name: string; value: string }[], name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";

/** The query parameters of an address. */
function queryOf(url: string): { name: string; value: string }[] {
  try {
    return [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

/** One recorded request as a HAR entry, with secrets redacted. */
function entryOf(r: NetworkEntry, body: string | undefined) {
  const url = redactUrl(r.url);
  const requestHeaders = headerPairs(r.requestHeaders);
  const responseHeaders = headerPairs(r.responseHeaders);
  const status = Number(r.status);
  const common = { httpVersion: "HTTP/1.1", cookies: [], headersSize: -1, bodySize: -1 };
  const time = r.ms ?? 0;
  return {
    startedDateTime: new Date((r.wallTime ?? 0) * 1000).toISOString(),
    time,
    request: {
      method: r.method,
      url,
      headers: requestHeaders,
      queryString: queryOf(url),
      ...(r.postData ? { postData: { mimeType: headerValue(requestHeaders, "content-type"), text: redactBody(r.postData).slice(0, MAX_BODY) } } : {}),
      ...common,
    },
    response: {
      // A request that failed has no status: say why instead.
      status: status || 0,
      statusText: status ? "" : redactText(r.status),
      headers: responseHeaders,
      content: { size: -1, mimeType: r.mimeType ?? "", ...(body === undefined ? {} : { text: body }) },
      redirectURL: headerValue(responseHeaders, "location"),
      ...common,
    },
    cache: {},
    timings: { send: 0, wait: time, receive: 0 },
  };
}

/** The whole HAR file as text, with personal data removed from every string. */
export function toHar(entries: readonly NetworkEntry[], version: string, bodies: ReadonlyMap<number, string> = new Map()): string {
  const log = { version: "1.2", creator: { name: "copilot-in-browser", version }, entries: entries.map((r) => entryOf(r, bodies.get(r.n))) };
  // Every string of the file: addresses and card numbers hide in URLs, headers and bodies alike.
  return `${JSON.stringify({ log }, (_key, value: unknown) => (typeof value === "string" ? redactPersonal(value) : value), 2)}\n`;
}
