import {
    EVENT_CONTRACT_VERSION,
    type ErrorEvent,
    type IngestBatch,
    type RequestEvent,
} from "@visorhq/contract";

export type TransportOptions = {
    url: string; // base url of the visor server
    key: string; // ingest key
    timeoutMs?: number; // default 5000
    maxRetries?: number; // default 3
    baseDelayMs?: number; // default 500, first backoff step
    onError?: (error: Error) => void; // called once per failure streak, not per attempt
    fetchImpl?: typeof fetch; // injectable so tests need no visor server
    isStopped?: () => boolean; // once true, nothing more is sent or retried
};

export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

// past this, waiting inside the send would stall the queue, so pause instead
const MAX_RETRY_AFTER_WAIT_MS = 10_000;

export function retryAfterMs(header: string | null): number | undefined {
    if (header === null) return undefined;
    const trimmed = header.trim();
    if (trimmed === "") return undefined;

    const seconds = Number(trimmed);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(trimmed) - Date.now();

    return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

async function serverMessage(response: Response): Promise<string | undefined> {
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;

    return typeof body?.error === "string" ? body.error : undefined;
}

export type IngestPayload = {
    events: RequestEvent[];
    errors: ErrorEvent[];
};

export function createTransport(
    options: TransportOptions,
): (payload: IngestPayload) => Promise<void> {
    const endpoint = `${options.url.replace(/\/+$/, "")}/api/ingest`;
    const timeoutMs = options.timeoutMs ?? 5000;
    const maxRetries = options.maxRetries ?? 3;
    const baseDelayMs = options.baseDelayMs ?? 500;
    const fetchImpl = options.fetchImpl ?? fetch;

    // one log line per outage, not one per batch
    let failing = false;
    // set when the visor server says stop for a while, like a used up daily quota
    let pausedUntil = 0;

    return async (payload) => {
        if (pausedUntil > 0 && Date.now() < pausedUntil) {
            throw new Error("ingest paused until the visor server allows it again");
        }

        for (let attempt = 0; ; attempt += 1) {
            if (options.isStopped?.()) {
                throw new Error("closed before everything was sent");
            }

            let error: Error | undefined;
            let retryable = true;
            let waitMs: number | undefined;
            // fresh on every retry, so time spent waiting never looks like a wrong clock
            const batch: IngestBatch = {
                version: EVENT_CONTRACT_VERSION,
                sentAt: Date.now(),
                events: payload.events,
                ...(payload.errors.length > 0 ? { errors: payload.errors } : {}),
            };

            try {
                const response = await fetchImpl(endpoint, {
                    method: "POST",
                    headers: {
                        "content-type": "application/json",
                        authorization: `Bearer ${options.key}`,
                    },
                    body: JSON.stringify(batch),
                    signal: AbortSignal.timeout(timeoutMs),
                });

                if (response.ok) {
                    await response.body?.cancel();
                    failing = false;
                    return;
                }

                // a 4xx means the key or the payload is wrong, and still will be next time
                retryable = response.status === 429 || response.status >= 500;
                waitMs = retryAfterMs(response.headers.get("retry-after"));

                if (waitMs !== undefined && waitMs > MAX_RETRY_AFTER_WAIT_MS) {
                    pausedUntil = Date.now() + waitMs;
                    retryable = false;
                }

                const message = await serverMessage(response);
                // fetch leaves the key behind when it follows one to another address
                const redirect = response.redirected ? `, after a redirect to ${response.url}` : "";
                error = new Error(
                    `ingest failed: ${response.status}${message ? ` ${message}` : ""}${redirect}`,
                );
            } catch (cause) {
                error = cause instanceof Error ? cause : new Error(String(cause));
            }

            if (!retryable || attempt >= maxRetries) {
                if (!failing) {
                    failing = true;
                    // an async one that fails would end the host app
                    void Promise.resolve(options.onError?.(error)).catch(() => undefined);
                }
                throw error;
            }

            // jitter, so every instance of the host app does not retry on the same millisecond
            await sleep(waitMs ?? baseDelayMs * 2 ** attempt * (0.5 + Math.random() * 0.5));
        }
    };
}
