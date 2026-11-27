import { describe, expect, it } from "vitest";
import { RecoveryBudget } from "../extension/src/sidepanel/recovery";

describe("RecoveryBudget", () => {
  it("allows three restarts in two minutes, then more once the window has passed", () => {
    const b = new RecoveryBudget();
    expect([b.take(0), b.take(1000), b.take(2000), b.take(3000)]).toEqual([true, true, true, false]);
    expect(b.take(120_000)).toBe(true);
    expect(b.take(120_500)).toBe(false);
  });
});
