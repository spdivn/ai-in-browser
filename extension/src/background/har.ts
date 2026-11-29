/** The recorded requests as a HAR 1.2 file: headers, URLs and sent bodies redacted, no response bodies. */
import type { NetworkEntry } from "./debugger";
import { headerPairs, redactBody, redactText, redactUrl } from "./redact";

const MAX_BODY = 20_000;

const headerValue = (headers: { name: string; value: string }[], name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";

function queryOf(url: string): { name: string; value: string }[] {
  try {
    return [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

function entryOf(r: NetworkEntry) {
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
      content: { size: -1, mimeType: r.mimeType ?? "" },
      redirectURL: headerValue(responseHeaders, "location"),
      ...common,
    },
    cache: {},
    timings: { send: 0, wait: time, receive: 0 },
  };
}

export const toHar = (entries: readonly NetworkEntry[], version: string): string =>
  `${JSON.stringify({ log: { version: "1.2", creator: { name: "copilot-in-browser", version }, entries: entries.map(entryOf) } }, null, 2)}\n`;
