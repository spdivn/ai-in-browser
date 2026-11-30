import { afterEach, describe, expect, it, vi } from "vitest";
import { FRAME_MS, IconAnimator, LOOK_FRAMES } from "../extension/src/icon";

describe("IconAnimator", () => {
  afterEach(() => vi.useRealTimers());

  it("cycles the eye frames while running and rests them when stopped", () => {
    vi.useFakeTimers();
    const show = vi.fn();
    const anim = new IconAnimator(show);
    anim.start();
    anim.start();
    vi.advanceTimersByTime(FRAME_MS * LOOK_FRAMES.length);
    expect(show.mock.calls.map((c) => c[0])).toEqual([...LOOK_FRAMES.slice(1), LOOK_FRAMES[0]]);
    expect(anim.running()).toBe(true);

    show.mockClear();
    anim.stop();
    expect(show).toHaveBeenCalledWith(0);
    vi.advanceTimersByTime(FRAME_MS * 3);
    expect(show).toHaveBeenCalledTimes(1);
    expect(anim.running()).toBe(false);
  });
});
