import { describe, expect, it } from "vitest";
import { toHar } from "../extension/src/background/har";
import { redactBody } from "../extension/src/background/redact";

const entry = {
  n: 1,
  id: "r1",
  loader: "l",
  method: "POST",
  url: "https://a.it/api?q=1&token=SEGRETO",
  type: "XHR",
  status: "302",
  requestHeaders: { Authorization: "Bearer SEGRETO", Accept: "*/*", "Content-Type": "application/json" },
  postData: '{"password":"SEGRETO","name":"x"}',
  responseHeaders: { "Set-Cookie": "sid=SEGRETO", Location: "/next?code=SEGRETO" },
  mimeType: "application/json",
  wallTime: 0,
  ms: 12,
};

describe("HAR export", () => {
  it("is a HAR 1.2 log without any secret", () => {
    const text = toHar([entry], "9.9.9");
    expect(text).not.toContain("SEGRETO");
    const { log } = JSON.parse(text);
    expect(log.version).toBe("1.2");
    expect(log.creator).toEqual({ name: "copilot-in-browser", version: "9.9.9" });
    expect(log.entries[0]).toMatchObject({
      startedDateTime: "1970-01-01T00:00:00.000Z",
      time: 12,
      request: {
        method: "POST",
        url: "https://a.it/api?q=1&token=[redacted]",
        queryString: [
          { name: "q", value: "1" },
          { name: "token", value: "[redacted]" },
        ],
        postData: { mimeType: "application/json", text: '{"password":"[redacted]","name":"x"}' },
      },
      response: { status: 302, redirectURL: "/next?code=[redacted]", content: { mimeType: "application/json" } },
      timings: { send: 0, wait: 12, receive: 0 },
    });
  });

  it("gives status 0 to a request that failed, keeping why", () => {
    const { log } = JSON.parse(toHar([{ ...entry, status: "net::ERR_FAILED", ms: undefined, responseHeaders: undefined }], "1"));
    expect(log.entries[0].response).toMatchObject({ status: 0, statusText: "net::ERR_FAILED" });
    expect(log.entries[0].time).toBe(0);
  });

  it("redacts the secret fields of a multipart body", () => {
    const body = [
      "--x",
      'Content-Disposition: form-data; name="password"',
      "",
      "SEGRETO",
      "--x",
      'Content-Disposition: form-data; name="city"',
      "",
      "Roma",
      "--x--",
    ].join("\r\n");
    expect(redactBody(body)).not.toContain("SEGRETO");
    expect(redactBody(body)).toContain("Roma");
  });
});
