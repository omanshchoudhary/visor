import { prisma } from "../db.ts";
import { logger } from "../logger.ts";
import { floorToDay } from "./rollup.ts";
import { createPeriodicJob, type Scheduler } from "./scheduler.ts";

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
    errors: number;
    minutes: number;
    hours: number;
    days: number;
    alerts: number;
    deploys: number;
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
export async function pruneOldData(
    options: RetentionOptions,
    now = new Date(),
    unrolledDays: Date[] = [],
): Promise<Pruned> {
    const limit = options.batchSize ?? BATCH_SIZE;
    const events = cutoff(now, options.eventsDays);
    const minutes = cutoff(now, options.minutesDays);
    const hours = cutoff(now, options.hoursDays);
    const days = cutoff(now, options.daysDays);
    const unrolled = unrolledDays.map((day) => day.toISOString());

    return {
        events: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "Event" WHERE ctid IN (
                    SELECT ctid FROM "Event"
                    WHERE "startedAt" < ${events}
                        AND date_trunc('day', "startedAt", 'UTC') <> ALL(${unrolled}::timestamptz[])
                    LIMIT ${batch}
                )`,
            limit,
        ),
        errors: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "ErrorEvent" WHERE ctid IN (
                    SELECT ctid FROM "ErrorEvent" WHERE "startedAt" < ${events} LIMIT ${batch}
                )`,
            limit,
        ),
        minutes: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "RouteMinute" WHERE ctid IN (
                    SELECT ctid FROM "RouteMinute"
                    WHERE "minute" < ${minutes}
                        AND date_trunc('day', "minute", 'UTC') <> ALL(${unrolled}::timestamptz[])
                    LIMIT ${batch}
                )`,
            limit,
        ),
        hours: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "RouteHour" WHERE ctid IN (
                    SELECT ctid FROM "RouteHour"
                    WHERE "hour" < ${hours}
                        AND date_trunc('day', "hour", 'UTC') <> ALL(${unrolled}::timestamptz[])
                    LIMIT ${batch}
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
        alerts: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "Alert" WHERE ctid IN (
                    SELECT ctid FROM "Alert"
                    WHERE "startedAt" < ${hours} AND "endedAt" IS NOT NULL LIMIT ${batch}
                )`,
            limit,
        ),
        deploys: await deleteInBatches(
            (batch) => prisma.$executeRaw`
                DELETE FROM "Deploy" WHERE ctid IN (
                    SELECT ctid FROM "Deploy" WHERE "deployedAt" < ${days} LIMIT ${batch}
                )`,
            limit,
        ),
    };
}

export type RetentionJobOptions = RetentionOptions & {
    intervalMs: number;
    beforePrune?: (now: Date) => Promise<Date[]>; // answers with the days to keep
};

export function createRetentionJob(options: RetentionJobOptions): Scheduler {
    return createPeriodicJob({
        intervalMs: options.intervalMs,
        errorMessage: "retention run failed",
        async onTick(now) {
            const unrolledDays = await options.beforePrune?.(now);
            const pruned = await pruneOldData(options, now, unrolledDays);
            const total =
                pruned.events +
                pruned.errors +
                pruned.minutes +
                pruned.hours +
                pruned.days +
                pruned.alerts +
                pruned.deploys;
            if (total > 0) logger.info({ pruned }, "retention deleted old data");

            return total;
        },
    });
}
