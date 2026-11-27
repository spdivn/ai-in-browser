import { describe, expect, it } from "vitest";
import { Backoff } from "../extension/src/background/backoff";

describe("Backoff", () => {
  it("doubles up to the cap", () => {
    const b = new Backoff(1000, 20_000);
    expect([1, 2, 3, 4, 5, 6, 7].map(() => b.next())).toEqual([1000, 2000, 4000, 8000, 16_000, 20_000, 20_000]);
    b.reset();
    expect(b.next()).toBe(1000);
  });

  it("starts again from the minimum only after a stable connection", () => {
    const b = new Backoff(1000, 20_000, 10_000);
    b.next();
    b.next();
    b.connected(0);
    b.disconnected(9_999);
    expect(b.next()).toBe(4000);
    b.connected(20_000);
    b.disconnected(30_000);
    expect(b.next()).toBe(1000);
  });
});
