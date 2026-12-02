/**
 * Limits failed sign-in attempts, in memory (enough for one server; resets on restart).
 *
 * Per email: stops guessing one account's password.
 * Per IP, with a higher limit: an office shares one public IP, so a low limit there
 * would let one person (or one attacker) lock everyone out.
 */
export class LoginThrottle {
  private failures = new Map<string, { count: number; since: number }>();

  constructor(
    private readonly limits = { perEmail: 10, perIp: 50 },
    private readonly windowMs = 15 * 60_000,
  ) {}

  private keys(ip: string, email: string): [string, number][] {
    return [
      [`ip:${ip}`, this.limits.perIp],
      [`email:${email.toLowerCase()}`, this.limits.perEmail],
    ];
  }

  /** Seconds until another attempt is allowed, or 0. */
  retryAfter(ip: string, email: string, now = Date.now()): number {
    let wait = 0;
    for (const [key, max] of this.keys(ip, email)) {
      const f = this.failures.get(key);
      if (!f) continue;
      if (now - f.since > this.windowMs) this.failures.delete(key);
      else if (f.count >= max) wait = Math.max(wait, Math.ceil((f.since + this.windowMs - now) / 1000));
    }
    return wait;
  }

  fail(ip: string, email: string, now = Date.now()) {
    for (const [key] of this.keys(ip, email)) {
      const f = this.failures.get(key);
      if (!f || now - f.since > this.windowMs) this.failures.set(key, { count: 1, since: now });
      else f.count++;
    }
  }

  /** A correct password clears that account's count, not the whole address. */
  succeed(_ip: string, email: string) {
    this.failures.delete(`email:${email.toLowerCase()}`);
  }
}
