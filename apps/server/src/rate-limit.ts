interface Bucket {
  tokens: number;
  lastRefillMs: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number
  ) {}

  consume(key: string, nowMs = Date.now()): { readonly allowed: boolean; readonly retryAfterSeconds: number } {
    const existing = this.buckets.get(key);
    if (!existing) {
      this.buckets.set(key, { tokens: this.capacity - 1, lastRefillMs: nowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    const elapsedSec = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
    existing.tokens = Math.min(this.capacity, existing.tokens + elapsedSec * this.refillPerSecond);
    existing.lastRefillMs = nowMs;

    if (existing.tokens >= 1) {
      existing.tokens -= 1;
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const needed = 1 - existing.tokens;
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(needed / this.refillPerSecond))
    };
  }
}
