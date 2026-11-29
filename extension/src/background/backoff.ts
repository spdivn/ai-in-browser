/** Exponential retry delays; a connection that lived long enough starts again from the minimum. */
export class Backoff {
  private delay: number;
  private connectedAt: number | undefined;

  /** Delays grow from `min` to `max`. */
  constructor(
    private min = 1000,
    /** Below the 30 s idle limit of an MV3 service worker, so the timer fires before Chrome can stop it. */
    private max = 20_000,
    private stableMs = 10_000,
  ) {
    this.delay = min;
  }

  /** The delay to wait before the next attempt; each one is twice the previous. */
  next(): number {
    const d = this.delay;
    this.delay = Math.min(this.delay * 2, this.max);
    return d;
  }

  /** Starts again from the shortest delay. */
  reset(): void {
    this.delay = this.min;
  }

  /** Notes when a connection was established. */
  connected(now: number): void {
    this.connectedAt = now;
  }

  /** Resets the delay only when the lost connection had lasted long enough. */
  disconnected(now: number): void {
    if (this.connectedAt !== undefined && now - this.connectedAt >= this.stableMs) this.reset();
    this.connectedAt = undefined;
  }
}
