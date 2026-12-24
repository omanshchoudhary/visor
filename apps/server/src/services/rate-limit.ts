import { config } from "../config.ts";
import { HttpError } from "../errors.ts";

export type Bucket = {
    tokens: number;
    lastRefillAt: number;
};

export type RateLimiterOptions = {
    capacity: number;
    refillPerSecond: number;
    message?: string;
};

export type RateLimiter = {
    consume: (key: string, cost: number, now?: number) => void;
    forget: (key: string) => void;
    reset: () => void;
};

const EVICT_THRESHOLD = 1024;

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
    const buckets = new Map<string, Bucket>();
    const fullRefillMs = (options.capacity / options.refillPerSecond) * 1000;

    function prune(now: number): void {
        for (const [key, bucket] of buckets) {
            if (now - bucket.lastRefillAt >= fullRefillMs) {
                buckets.delete(key);
            }
        }
    }

    function consume(key: string, cost: number, now = Date.now()): void {
        if (buckets.size >= EVICT_THRESHOLD) {
            prune(now);
        }

        const bucket = buckets.get(key) ?? { tokens: options.capacity, lastRefillAt: now };
        const elapsed = Math.max(0, now - bucket.lastRefillAt);
        const tokens = Math.min(
            options.capacity,
            bucket.tokens + (elapsed / 1000) * options.refillPerSecond,
        );

        if (tokens < cost) {
            const retryAfter = Math.ceil((cost - tokens) / options.refillPerSecond);
            throw new HttpError(429, options.message ?? "Rate limit exceeded", retryAfter);
        }

        buckets.set(key, { tokens: tokens - cost, lastRefillAt: now });
    }

    return {
        consume,
        forget: (key) => {
            buckets.delete(key);
        },
        reset: () => {
            buckets.clear();
        },
    };
}

export const ingestRateLimiter = createRateLimiter({
    capacity: config.INGEST_BURST,
    refillPerSecond: config.INGEST_EVENTS_PER_SECOND,
});

// per account, and a successful login clears it
export const loginRateLimiter = createRateLimiter({
    capacity: 10,
    refillPerSecond: 1 / 60,
    message: "Too many login attempts. Try again in a minute.",
});

// shared by everyone, the address behind a proxy can't be trusted to tell visitors apart
export const signUpRateLimiter = createRateLimiter({
    capacity: 50,
    refillPerSecond: 1 / 10,
    message: "Too many sign-ups right now. Try again in a minute.",
});

// per key, nobody ships this often
export const deployRateLimiter = createRateLimiter({
    capacity: 30,
    refillPerSecond: 1 / 60,
    message: "Too many deploys. Try again in a minute.",
});

// per project, the button is only there to try a connection
export const testAlertRateLimiter = createRateLimiter({
    capacity: 5,
    refillPerSecond: 1 / 60,
    message: "Too many test alerts. Try again in a minute.",
});

// per user, so nobody can use visor to send mail in bulk
export const inviteRateLimiter = createRateLimiter({
    capacity: 20,
    refillPerSecond: 1 / 180,
    message: "Too many invites. Try again in a few minutes.",
});
