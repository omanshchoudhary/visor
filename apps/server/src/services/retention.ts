import { prisma } from "../db.ts";
import { logger } from "../logger.ts";
import { floorToDay } from "./rollup.ts";
import type { Scheduler } from "./scheduler.ts";

const DAY_MS = 86_400_000;
// small enough that no single delete holds its locks for long
const BATCH_SIZE = 5000;

export type RetentionOptions = {
    eventsDays: number; // raw events
    minutesDays: number; // minute rollups
    hoursDays: number; // hour rollups
    daysDays: number; // day rollups
    batchSize?: number;
};

export type Pruned = {
    events: number;
    minutes: number;
    hours: number;
    days: number;
};

function cutoff(now: Date, days: number): Date {
    return new Date(floorToDay(now).getTime() - days * DAY_MS);
}

// deletes in batches until nothing older than the cutoff is left
async function deleteInBatches(
    deleteBatch: (limit: number) => Promise<number>,
    limit: number,
): Promise<number> {
    let total = 0;

    for (;;) {
        const deleted = await deleteBatch(limit);
        total += deleted;

        if (deleted < limit) return total;
    }
}

// two visor servers running this at once is harmless, a row can only be deleted once
export async function pruneOldData(options: RetentionOptions, now = new Date()): Promise<Pruned> {
    const limit = options.batchSize ?? BATCH_SIZE;
    const events = cutoff(now, options.eventsDays);
    const minutes = cutoff(now, options.minutesDays);
    const hours = cutoff(now, options.hoursDays);
    const days = cutoff(now, options.daysDays);

    return {
        events: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "Event" WHERE ctid IN (
                    SELECT ctid FROM "Event" WHERE "startedAt" < ${events} LIMIT ${batch}
                )`,
            limit,
        ),
        minutes: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "RouteMinute" WHERE ctid IN (
                    SELECT ctid FROM "RouteMinute" WHERE "minute" < ${minutes} LIMIT ${batch}
                )`,
            limit,
        ),
        hours: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "RouteHour" WHERE ctid IN (
                    SELECT ctid FROM "RouteHour" WHERE "hour" < ${hours} LIMIT ${batch}
                )`,
            limit,
        ),
        days: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "RouteDay" WHERE ctid IN (
                    SELECT ctid FROM "RouteDay" WHERE "day" < ${days} LIMIT ${batch}
                )`,
            limit,
        ),
    };
}

export type RetentionJobOptions = RetentionOptions & {
    intervalMs: number;
};

export function createRetentionJob(options: RetentionJobOptions): Scheduler {
    let timer: ReturnType<typeof setInterval> | undefined;
    // held while a run is going, so the next one joins it instead of overlapping
    let inFlight: Promise<number> | undefined;

    function tick(now = new Date()): Promise<number> {
        inFlight ??= pruneOldData(options, now)
            .then((pruned) => {
                const total = pruned.events + pruned.minutes + pruned.hours + pruned.days;
                if (total > 0) logger.info({ pruned }, "retention deleted old data");

                return total;
            })
            .finally(() => {
                inFlight = undefined;
            });

        return inFlight;
    }

    function start(): void {
        timer ??= setInterval(() => {
            tick().catch((error: unknown) => {
                logger.error({ error }, "retention run failed");
            });
        }, options.intervalMs);
    }

    function stop(): void {
        if (timer !== undefined) {
            clearInterval(timer);
            timer = undefined;
        }
    }

    return { tick, start, stop };
}
