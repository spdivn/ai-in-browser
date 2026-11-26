import { describe, expect, it } from "vitest";
import { NativeDecoder, encodeNative } from "../host/src/native-codec";

describe("native codec", () => {
  it("encodes with uint32 little-endian length prefix", () => {
    const frame = encodeNative({ a: "è" });
    const body = Buffer.from(JSON.stringify({ a: "è" }), "utf8");
    expect(frame.readUInt32LE(0)).toBe(body.length);
    expect(frame.subarray(4).equals(body)).toBe(true);
  });

  it("decodes frames split across chunks and multiple frames per chunk", () => {
    const all = Buffer.concat([encodeNative({ n: 1 }), encodeNative({ n: 2 })]);
    const dec = new NativeDecoder();
    expect(dec.push(all.subarray(0, 3))).toEqual([]);
    expect(dec.push(all.subarray(3, 10))).toEqual([]);
    expect(dec.push(all.subarray(10))).toEqual([{ n: 1 }, { n: 2 }]);
  });
});
