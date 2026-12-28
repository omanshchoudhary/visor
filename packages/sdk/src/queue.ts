import type { RequestEvent } from "@visorhq/contract";

export type SendBatch<T> = (items: T[]) => Promise<void>;

export type QueueOptions<T = RequestEvent> = {
    capacity: number; // hard ceiling on events held in memory
    batchSize: number; // flush as soon as this many are waiting
    maxBatchSize?: number; // most events one send carries when a backlog builds, default batchSize
    flushIntervalMs: number; // flush this often even when half empty
    send: SendBatch<T>;
};

type QueueStats = {
    size: number; // events waiting right now
    dropped: number; // events thrown away to stay under capacity
    failed: number; // events lost because a send rejected
};

type EventQueue<T> = {
    add: (item: T) => void;
    flush: () => Promise<void>;
    sendAll: () => Promise<void>;
    close: () => Promise<void>;
    stats: () => QueueStats;
};

export function createEventQueue<T = RequestEvent>(options: QueueOptions<T>): EventQueue<T> {
    const batchSize = Math.max(1, options.batchSize);
    const maxBatchSize = Math.max(1, options.maxBatchSize ?? batchSize);
    const buffer: T[] = [];
    let dropped = 0;
    let failed = 0;
    // held while a drain is running, so a second flush joins it instead of overlapping
    let inFlight: Promise<void> | undefined;
    let closed = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    // the first splice runs before the first await, so add() can drain in its own tick
    async function drain(untilEmpty: boolean): Promise<void> {
        while (buffer.length > 0) {
            const batch = buffer.splice(0, maxBatchSize);

            try {
                await options.send(batch);
            } catch {
                failed += batch.length;
                return;
            }

            if (!untilEmpty && buffer.length < batchSize) {
                return;
            }
        }
    }

    function flush(): Promise<void> {
        inFlight ??= drain(false).finally(() => {
            inFlight = undefined;
        });

        return inFlight;
    }

    async function sendAll(): Promise<void> {
        // let whatever is in flight land, then send the remainder, partial batch and all
        while (inFlight) {
            await inFlight;
        }
        inFlight = drain(true).finally(() => {
            inFlight = undefined;
        });
        await inFlight;
    }

    timer = setInterval(() => void flush(), options.flushIntervalMs);
    timer.unref?.();

    return {
        add(item) {
            if (closed) return;

            buffer.push(item);
            if (buffer.length >= batchSize) void flush();

            if (buffer.length > options.capacity) {
                const excess = buffer.length - options.capacity;
                buffer.splice(0, excess);
                dropped += excess;
            }
        },
        flush,
        sendAll,
        async close() {
            closed = true;
            if (timer) clearInterval(timer);
            timer = undefined;
            await sendAll();
        },

        stats: () => ({ size: buffer.length, dropped, failed }),
    };
}
