export class RateLimiter {
  #attempts = new Map();

  constructor({ limit = 10, windowMs = 60_000 } = {}) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new TypeError("Rate limit must be a positive integer");
    }
    if (!Number.isInteger(windowMs) || windowMs < 1) {
      throw new TypeError("Rate-limit window must be positive");
    }
    this.limit = limit;
    this.windowMs = windowMs;
  }

  check(key, now = Date.now()) {
    const normalizedKey = String(key || "unknown");
    let entry = this.#attempts.get(normalizedKey);
    if (!entry || now - entry.startedAt >= this.windowMs) {
      entry = { startedAt: now, count: 0 };
      this.#attempts.set(normalizedKey, entry);
    }
    entry.count += 1;
    const allowed = entry.count <= this.limit;
    return {
      allowed,
      remaining: Math.max(0, this.limit - entry.count),
      retryAfterMs: allowed ? 0 : this.windowMs - (now - entry.startedAt),
    };
  }

  consume(key, now) {
    return this.check(key, now);
  }

  isAllowed(key, now) {
    return this.check(key, now).allowed;
  }

  reset() {
    this.#attempts.clear();
  }
}

export function createRateLimiter(options) {
  return new RateLimiter(options);
}

export function createLoginLimiter(options = {}) {
  return createRateLimiter({ limit: 10, windowMs: 60_000, ...options });
}

export function createCheckinLimiter(options = {}) {
  return createRateLimiter({ limit: 10, windowMs: 60_000, ...options });
}
