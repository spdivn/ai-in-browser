// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { MAX_RAW_BYTES, readImage } from "../extension/src/sidepanel/images";

describe("readImage", () => {
  it("returns base64 data and the mime type", async () => {
    const img = await readImage(new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
    expect(img).toEqual({ mimeType: "image/png", data: "AQID" });
  });

  it("rejects unsupported types and oversized images it cannot shrink", async () => {
    await expect(readImage(new File(["x"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow(/format/i);
    await expect(readImage(new File([new Uint8Array(MAX_RAW_BYTES + 1)], "b.png", { type: "image/png" }))).rejects.toThrow(/too large/i);
  });
});
