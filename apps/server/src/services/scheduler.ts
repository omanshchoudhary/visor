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

// one bucket that can't be rolled must not hold back the others, so it fails after they ran
async function rollEach(buckets: Date[], roll: (bucket: Date) => Promise<number>): Promise<number> {
    const failures: unknown[] = [];
    let rows = 0;

    for (const bucket of buckets) {
        try {
            rows += await roll(bucket);
        } catch (error) {
            failures.push(error);
        }
    }

    if (failures.length > 0) throw failures[0];

    return rows;
}

// late minutes are rolled even when the regular window failed
async function rollWindow(minutes: Date[], now: Date): Promise<number> {
    const [regular] = await Promise.allSettled([rollEach(minutes, rollupMinute)]);
    const late = await rollLateMinutes(now);

    if (regular.status === "rejected") throw regular.reason;

    return regular.value + late;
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
        onTick: (now) => rollEach(options.bucketsToRoll(now, options.lag), options.rollBucket),
    });
}

// Rolls minutes that got events after their window, then their hours and days once closed.
export async function rollLateMinutes(now: Date): Promise<number> {
    const late = await prisma.lateMinute.findMany({ orderBy: { minute: "asc" } });
    const hours = new Map<number, Date>();
    const days = new Map<number, Date>();
    const failures: unknown[] = [];
    let rows = 0;

    for (const { minute } of late) {
        // cleared before the roll, so events landing during it mark the minute again
        await prisma.lateMinute.deleteMany({ where: { minute } });

        try {
            rows += await rollupMinute(minute);
        } catch (error) {
            await prisma.lateMinute.createMany({ data: [{ minute }], skipDuplicates: true });
            failures.push(error);
            continue;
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

    if (failures.length > 0) throw failures[0];

    return rows;
}

// Rolls the last stretch once at startup, so minutes left behind while the server was down still count.
export async function catchUp(now: Date, minutes: number): Promise<number> {
    return rollWindow(minutesToRoll(now, minutes), now);
}

export type SchedulerOptions = {
    intervalMs: number; // how often a tick fires
    lagMinutes: number; // how many closed minutes each tick recomputes
    afterRoll?: (now: Date) => Promise<void>; // runs even when a minute failed to roll
};

export function createScheduler(options: SchedulerOptions): Scheduler {
    return createPeriodicJob({
        intervalMs: options.intervalMs,
        errorMessage: "rollup tick failed",
        async onTick(now) {
            const [rolled] = await Promise.allSettled([
                rollWindow(minutesToRoll(now, options.lagMinutes), now),
            ]);

            await options.afterRoll?.(now).catch((error: unknown) => {
                logger.error({ error }, "alert check failed");
            });

            if (rolled.status === "rejected") throw rolled.reason;

            return rolled.value;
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
