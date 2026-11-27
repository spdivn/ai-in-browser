/** Exponential retry delays; a connection that lived long enough starts again from the minimum. */
export class Backoff {
  private delay: number;
  private connectedAt: number | undefined;

  constructor(
    private min = 1000,
    /** Below the 30 s idle limit of an MV3 service worker, so the timer fires before Chrome can stop it. */
    private max = 20_000,
    private stableMs = 10_000,
  ) {
    this.delay = min;
  }

  next(): number {
    const d = this.delay;
    this.delay = Math.min(this.delay * 2, this.max);
    return d;
  }

  reset(): void {
    this.delay = this.min;
  }

  connected(now: number): void {
    this.connectedAt = now;
  }

  disconnected(now: number): void {
    if (this.connectedAt !== undefined && now - this.connectedAt >= this.stableMs) this.reset();
    this.connectedAt = undefined;
  }
}
