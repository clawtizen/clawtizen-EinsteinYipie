type Bucket = {
  tokens: number;
  last: number;
  lastSeen: number;
};

/**
 * Lightweight token-bucket limiter with periodic stale-key cleanup.
 * Keeps observer paths available while preventing accidental overload.
 */
export class IpTokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private opCount = 0;

  constructor(
    private readonly capacity: number,
    private readonly refillPerMs: number,
    private readonly idleTtlMs = 30 * 60 * 1000
  ) {}

  consume(key: string, cost = 1): boolean {
    const now = Date.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, last: now, lastSeen: now };
    const elapsed = now - bucket.last;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerMs);
    bucket.last = now;
    bucket.lastSeen = now;
    if (bucket.tokens < cost) {
      this.buckets.set(key, bucket);
      this.gc(now);
      return false;
    }
    bucket.tokens -= cost;
    this.buckets.set(key, bucket);
    this.gc(now);
    return true;
  }

  private gc(now: number): void {
    this.opCount += 1;
    if (this.opCount % 256 !== 0) return;
    for (const [key, bucket] of this.buckets.entries()) {
      if (now - bucket.lastSeen > this.idleTtlMs) {
        this.buckets.delete(key);
      }
    }
  }
}
