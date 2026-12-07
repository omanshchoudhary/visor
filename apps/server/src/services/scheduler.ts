import { prisma } from "../db.ts";
import { logger } from "../logger.ts";
import {
    floorToDay,
    floorToHour,
    floorToMinute,
    rollupDay,
    rollupHour,
    rollupMinute,
} from "./rollup.ts";

export type Scheduler = {
    tick: (now?: Date) => Promise<number>;
    start: () => void;
    stop: () => void;
    drain: () => Promise<void>;
};

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

// The closed minutes behind now, oldest first, so the open one is left to finish.
export function minutesToRoll(now: Date, lagMinutes: number): Date[] {
    const current = floorToMinute(now).getTime();
    const minutes: Date[] = [];

    for (let back = lagMinutes; back >= 1; back -= 1) {
        minutes.push(new Date(current - back * MINUTE_MS));
    }

    return minutes;
}

export function hoursToRoll(now: Date, lagHours: number): Date[] {
    const current = floorToHour(now).getTime();
    const hours: Date[] = [];

    for (let back = lagHours; back >= 1; back -= 1) {
        hours.push(new Date(current - back * HOUR_MS));
    }

    return hours;
}

export function daysToRoll(now: Date, lagDays: number): Date[] {
    const current = floorToDay(now).getTime();
    const days: Date[] = [];

    for (let back = lagDays; back >= 1; back -= 1) {
        days.push(new Date(current - back * DAY_MS));
    }

    return days;
}

export type PeriodicJobOptions = {
    intervalMs: number;
    onTick: (now: Date) => Promise<number>;
    errorMessage: string;
};

export function createPeriodicJob(options: PeriodicJobOptions): Scheduler {
    let timer: ReturnType<typeof setInterval> | undefined;
    // held while a tick is running, so the next one joins it instead of overlapping
    let inFlight: Promise<number> | undefined;

    function tick(now = new Date()): Promise<number> {
        inFlight ??= options.onTick(now).finally(() => {
            inFlight = undefined;
        });

        return inFlight;
    }

    // Starts the timer, and starting one that already runs changes nothing.
    function start(): void {
        timer ??= setInterval(() => {
            tick().catch((error: unknown) => {
                logger.error({ error }, options.errorMessage);
            });
        }, options.intervalMs);
    }

    // Stops the timer so a shutdown does not leave a tick behind.
    function stop(): void {
        if (timer !== undefined) {
            clearInterval(timer);
            timer = undefined;
        }
    }

    // Waits for any in-flight tick to finish before shutting down.
    async function drain(): Promise<void> {
        await inFlight?.catch(() => undefined);
    }

    return { tick, start, stop, drain };
}

type BucketSchedulerOptions = {
    intervalMs: number;
    lag: number;
    bucketsToRoll: (now: Date, lag: number) => Date[];
    rollBucket: (bucket: Date) => Promise<number>;
};

function createBucketScheduler(options: BucketSchedulerOptions): Scheduler {
    return createPeriodicJob({
        intervalMs: options.intervalMs,
        errorMessage: "rollup tick failed",
        // Rolls every closed bucket in the window and answers with the rows written.
        async onTick(now) {
            let rows = 0;

            for (const bucket of options.bucketsToRoll(now, options.lag)) {
                rows += await options.rollBucket(bucket);
            }

            return rows;
        },
    });
}

// Rolls minutes that got events after their window, then their hours and days once closed.
export async function rollLateMinutes(now: Date): Promise<number> {
    const late = await prisma.lateMinute.findMany({ orderBy: { minute: "asc" } });
    const hours = new Map<number, Date>();
    const days = new Map<number, Date>();
    let rows = 0;

    for (const { minute } of late) {
        // cleared before the roll, so events landing during it mark the minute again
        await prisma.lateMinute.delete({ where: { minute } });

        try {
            rows += await rollupMinute(minute);
        } catch (error) {
            await prisma.lateMinute.createMany({ data: [{ minute }], skipDuplicates: true });
            throw error;
        }

        const hour = floorToHour(minute);
        const day = floorToDay(minute);
        hours.set(hour.getTime(), hour);
        days.set(day.getTime(), day);
    }

    for (const hour of hours.values()) {
        if (hour.getTime() + HOUR_MS <= now.getTime()) rows += await rollupHour(hour);
    }

    for (const day of days.values()) {
        if (day.getTime() + DAY_MS <= now.getTime()) rows += await rollupDay(day);
    }

    return rows;
}

// Rolls the last stretch once at startup, so minutes left behind while the server was down still count.
export async function catchUp(now: Date, minutes: number): Promise<number> {
    let rows = 0;

    for (const minute of minutesToRoll(now, minutes)) {
        rows += await rollupMinute(minute);
    }

    return rows + (await rollLateMinutes(now));
}

export type SchedulerOptions = {
    intervalMs: number; // how often a tick fires
    lagMinutes: number; // how many closed minutes each tick recomputes
};

export function createScheduler(options: SchedulerOptions): Scheduler {
    return createPeriodicJob({
        intervalMs: options.intervalMs,
        errorMessage: "rollup tick failed",
        async onTick(now) {
            let rows = 0;

            for (const minute of minutesToRoll(now, options.lagMinutes)) {
                rows += await rollupMinute(minute);
            }

            return rows + (await rollLateMinutes(now));
        },
    });
}

export type HourSchedulerOptions = {
    intervalMs: number;
    lagHours: number;
};

export function createHourScheduler(options: HourSchedulerOptions): Scheduler {
    return createBucketScheduler({
        intervalMs: options.intervalMs,
        lag: options.lagHours,
        bucketsToRoll: hoursToRoll,
        rollBucket: rollupHour,
    });
}

export type DaySchedulerOptions = {
    intervalMs: number;
    lagDays: number;
};

export function createDayScheduler(options: DaySchedulerOptions): Scheduler {
    return createBucketScheduler({
        intervalMs: options.intervalMs,
        lag: options.lagDays,
        bucketsToRoll: daysToRoll,
        rollBucket: rollupDay,
    });
}
