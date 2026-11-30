/** Allows at most `max` automatic session restarts in `windowMs`, so a crash loop ends with an error the user can see. */
export class RecoveryBudget {
  private attempts: number[] = [];

  /** Allows at most `max` automatic recoveries within a time window. */
  constructor(
    private max = 3,
    private windowMs = 120_000,
  ) {}

  /** Uses up one attempt; false when too many happened recently. */
  take(now: number): boolean {
    this.attempts = this.attempts.filter((t) => now - t < this.windowMs);
    if (this.attempts.length >= this.max) return false;
    this.attempts.push(now);
    return true;
  }
}
