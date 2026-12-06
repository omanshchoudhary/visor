import type { RequestHandler } from "express";

import { createRequestMiddleware } from "./middleware.ts";
import { createEventQueue } from "./queue.ts";
import { createTransport } from "./transport.ts";

export type VisorOptions = {
    url: string; // base url of the visor server
    key: string; // ingest key for one project
    batchSize?: number; // default 50
    capacity?: number; // default 1000 events held in memory
    flushIntervalMs?: number; // default 5000
    maxRetries?: number; // default 3
    onError?: (error: Error) => void; // called once per outage
    flushOnExit?: boolean; // default true, sends what is queued on SIGTERM or SIGINT
};

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;
const SHUTDOWN_TIMEOUT_MS = 2000;
const MAX_BATCH_SIZE = 500; // the server rejects bigger batches

export type Visor = RequestHandler & {
    close: () => Promise<void>;
};

export function visor(options: VisorOptions): Visor {
    const queue = createEventQueue({
        capacity: options.capacity ?? 1000,
        batchSize: options.batchSize ?? 50,
        maxBatchSize: MAX_BATCH_SIZE,
        flushIntervalMs: options.flushIntervalMs ?? 5000,
        send: createTransport({
            url: options.url,
            key: options.key,
            maxRetries: options.maxRetries,
            onError: options.onError,
        }),
    });

    const middleware = createRequestMiddleware({
        record: (event) => {
            queue.add(event);
        },
    });

    function onSignal(signal: NodeJS.Signals): void {
        stopListening();
        // our listener replaced node's default exit, so exit ourselves unless the host handles it
        const hostHandles = process.listenerCount(signal) > 0;

        void Promise.race([
            queue.close(),
            new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref()),
        ]).finally(() => {
            if (!hostHandles) process.kill(process.pid, signal);
        });
    }

    function stopListening(): void {
        for (const signal of SHUTDOWN_SIGNALS) process.off(signal, onSignal);
    }

    if (options.flushOnExit ?? true) {
        for (const signal of SHUTDOWN_SIGNALS) process.on(signal, onSignal);
    }

    return Object.assign(middleware, {
        close: () => {
            stopListening();
            return queue.close();
        },
    });
}
