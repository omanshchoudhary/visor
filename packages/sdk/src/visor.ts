import type { ErrorRequestHandler, RequestHandler } from "express";

import type { ErrorEvent, RequestEvent } from "@visorhq/contract";

import { deployVersion, reportDeploy } from "./deploy.ts";
import { createErrorHandler } from "./error-handler.ts";
import { createRequestMiddleware } from "./middleware.ts";
import { createEventQueue } from "./queue.ts";
import { createTransport } from "./transport.ts";

// configuration of visor for host
export type VisorOptions = {
    url: string | undefined; // base url of the visor server
    key: string | undefined; // ingest key for one project
    batchSize?: number; // default 50
    capacity?: number; // default 1000 events held in memory
    flushIntervalMs?: number; // default 5000
    maxRetries?: number; // default 3
    onError?: (error: Error) => void; // called once per outage
    flushOnExit?: boolean; // default true, sends what is queued on SIGTERM or SIGINT
    version?: string | false | undefined; // default is the commit your host sets, false reports no deploys
};

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;
const SHUTDOWN_TIMEOUT_MS = 2000;
const CLOSE_TIMEOUT_MS = 10_000;
const MAX_BATCH_SIZE = 500; // the visor server rejects bigger batches
const ERROR_CAPACITY = 100;
const ERROR_BATCH_SIZE = 10;
const ERROR_MAX_BATCH_SIZE = 100;

// a host can run several visors, and the last one to hear the signal ends the process for all
const flushing = new Set<Promise<void>>();

export type Visor = RequestHandler & {
    close: () => Promise<void>;
    errorHandler: () => ErrorRequestHandler;
};

function disabledVisor(): Visor {
    process.emitWarning("Visor is off because its url or key is missing. Nothing is recorded.");
    const middleware: RequestHandler = (_req, _res, next) => next();
    const errorHandler: ErrorRequestHandler = (err, _req, _res, next) => next(err);

    return Object.assign(middleware, {
        close: () => Promise.resolve(),
        errorHandler: () => errorHandler,
    });
}

export function visor(options: VisorOptions): Visor {
    if (!options.url || !options.key) return disabledVisor();

    const flushIntervalMs = options.flushIntervalMs ?? 5000;
    let stopped = false;
    const transport = createTransport({
        url: options.url,
        key: options.key,
        maxRetries: options.maxRetries,
        onError: options.onError,
        isStopped: () => stopped,
    });
    const queue = createEventQueue<RequestEvent>({
        capacity: options.capacity ?? 1000,
        batchSize: options.batchSize ?? 50,
        maxBatchSize: MAX_BATCH_SIZE,
        flushIntervalMs,
        send: (items) => transport({ events: items, errors: [] }),
    });
    const errorQueue = createEventQueue<ErrorEvent>({
        capacity: ERROR_CAPACITY,
        batchSize: ERROR_BATCH_SIZE,
        maxBatchSize: ERROR_MAX_BATCH_SIZE,
        flushIntervalMs,
        send: (items) => transport({ events: [], errors: items }),
    });
    const version = deployVersion(options.version);
    const stopReport =
        version === undefined
            ? undefined
            : reportDeploy({
                  url: options.url,
                  key: options.key,
                  version,
                  maxRetries: options.maxRetries,
              });

    async function closeQueues(): Promise<void> {
        await Promise.all([queue.close(), errorQueue.close()]);
    }

    async function sendWaiting(): Promise<void> {
        await Promise.all([queue.sendAll(), errorQueue.sendAll()]);
    }

    const middleware = createRequestMiddleware({
        record: (event) => {
            queue.add(event);
        },
    });

    function onSignal(signal: NodeJS.Signals): void {
        stopListening();
        stopReport?.();
        // our listener replaced node's default exit, so exit ourselves unless the host handles it
        const hostHandles = process.listenerCount(signal) > 0;

        const flushed = Promise.race([
            // a host that handles it still has requests to finish
            hostHandles ? sendWaiting() : closeQueues(),
            new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref()),
        ]).finally(() => flushing.delete(flushed));
        flushing.add(flushed);

        if (hostHandles) return;
        void Promise.all(flushing).finally(() => process.kill(process.pid, signal));
    }

    function stopListening(): void {
        for (const signal of SHUTDOWN_SIGNALS) process.off(signal, onSignal);
    }

    if (options.flushOnExit ?? true) {
        // first in line, because a once listener is already gone when the ones after it run
        for (const signal of SHUTDOWN_SIGNALS) process.prependListener(signal, onSignal);
    }

    return Object.assign(middleware, {
        close: async () => {
            stopListening();
            stopReport?.();
            let timer: ReturnType<typeof setTimeout> | undefined;
            const deadline = new Promise<void>((resolve) => {
                timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
            });

            await Promise.race([closeQueues(), deadline]);
            clearTimeout(timer);
            stopped = true;
        },
        errorHandler: () => createErrorHandler({ record: (event) => errorQueue.add(event) }),
    });
}
