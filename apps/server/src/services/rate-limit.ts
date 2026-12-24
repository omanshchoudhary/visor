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
    refund: (key: string, cost: number) => void;
    forget: (key: string) => void;
    reset: () => void;
};

const EVICT_THRESHOLD = 1024;

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
    const buckets = new Map<string, Bucket>();

    function tokensAt(bucket: Bucket, now: number): number {
        const elapsed = Math.max(0, now - bucket.lastRefillAt);
        return Math.min(
            options.capacity,
            bucket.tokens + (elapsed / 1000) * options.refillPerSecond,
        );
    }

    // a full bucket is the same as none
    function prune(now: number): void {
        for (const [key, bucket] of buckets) {
            if (tokensAt(bucket, now) >= options.capacity) {
                buckets.delete(key);
            }
        }
    }

    function consume(key: string, cost: number, now = Date.now()): void {
        if (buckets.size >= EVICT_THRESHOLD) {
            prune(now);
        }

        const bucket = buckets.get(key) ?? { tokens: options.capacity, lastRefillAt: now };
        const tokens = tokensAt(bucket, now);

        if (tokens < cost) {
            const retryAfter = Math.ceil((cost - tokens) / options.refillPerSecond);
            throw new HttpError(429, options.message ?? "Rate limit exceeded", retryAfter);
        }

        buckets.set(key, { tokens: tokens - cost, lastRefillAt: now });
    }

    return {
        consume,
        refund: (key, cost) => {
            const bucket = buckets.get(key);
            if (bucket !== undefined) {
                bucket.tokens += cost;
            }
        },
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

const LOGIN_LIMIT_MESSAGE = "Too many login attempts. Try again in a minute.";

// per account and visitor address, and a successful login clears it
export const loginRateLimiter = createRateLimiter({
    capacity: 10,
    refillPerSecond: 1 / 60,
    message: LOGIN_LIMIT_MESSAGE,
});

// per account from every address together, so one address alone can't use it up
export const accountLoginRateLimiter = createRateLimiter({
    capacity: 100,
    refillPerSecond: 1 / 6,
    message: LOGIN_LIMIT_MESSAGE,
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

// per key, an agent asks a few times per question
export const readRateLimiter = createRateLimiter({
    capacity: 60,
    refillPerSecond: 1,
    message: "Too many requests with this key. Try again in a minute.",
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
