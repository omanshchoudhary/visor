import { prisma } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";

// "visr", keeps our advisory locks apart from anything else using the database
const LOCK_NAMESPACE = 0x76697372;
const ROLLUP_LOCKS = { minute: 1, hour: 2, day: 3 } as const;
// reads now happen inside the transaction, and a busy minute takes longer than prisma's 5s default
const ROLLUP_TRANSACTION = { timeout: 60_000 } as const;

// held until the transaction ends, so a second visor server waits its turn instead of colliding
async function lockRollup(tx: Prisma.TransactionClient, level: number): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE}::int, ${level}::int)`;
}

export type RollupEvent = {
    route: string;
    method: string;
    statusCode: number;
    durationUs: number;
    startedAt: Date;
};

export type RouteMinuteRow = {
    projectId: string;
    route: string;
    method: string;
    minute: Date;
    requests: number;
    clientErrors: number;
    serverErrors: number;
    durationSumUs: bigint;
    durationMaxUs: number;
    latency: number[];
};

// upper edge of each band in microseconds, last band catches everything slower
export const LATENCY_BANDS = [
    1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000, 512_000, 1_024_000,
    2_048_000, 4_096_000, 8_192_000, 16_384_000, 32_768_000,
] as const;

export const BAND_COUNT = LATENCY_BANDS.length + 1;

// Picks the slot a single request falls in, so durations become counts instead of a list.
export function bandFor(durationUs: number): number {
    for (const [band, edge] of LATENCY_BANDS.entries()) {
        if (durationUs <= edge) {
            return band;
        }
    }

    return BAND_COUNT - 1;
}

// Example: 2026-11-02 15:30:38.749 becomes 2026-11-02 15:30:00.000.
export function floorToMinute(at: Date): Date {
    const minute = new Date(at);
    minute.setUTCSeconds(0, 0);
    return minute;
}

// Adds the bands position by position, so a range of minutes reads as one histogram.
export function mergeLatency(histograms: number[][]): number[] {
    const merged = new Array<number>(BAND_COUNT).fill(0);

    for (const histogram of histograms) {
        for (let band = 0; band < BAND_COUNT; band += 1) {
            merged[band] = (merged[band] ?? 0) + (histogram[band] ?? 0);
        }
    }

    return merged;
}

// Spreads a band's requests evenly across it, never past the slowest real request.
export function percentile(latency: number[], quantile: number, maxUs: number): number {
    const total = latency.reduce((sum, count) => sum + count, 0);

    if (total === 0) {
        return 0;
    }

    const rank = Math.max(1, Math.ceil(quantile * total));
    let seen = 0;

    for (const [band, count] of latency.entries()) {
        if (seen + count >= rank) {
            const lower = LATENCY_BANDS[band - 1] ?? 0;
            // the overflow band has no edge of its own, so it ends at the slowest request
            const upper = Math.min(LATENCY_BANDS[band] ?? maxUs, maxUs);

            return Math.round(lower + (upper - lower) * ((rank - seen) / count));
        }

        seen += count;
    }

    return maxUs;
}

// One row per route, method and minute, so events of the same group fold into each other.
export function rollEvents(projectId: string, events: RollupEvent[]): RouteMinuteRow[] {
    const routeMinutes = new Map<string, RouteMinuteRow>();

    for (const event of events) {
        const minute = floorToMinute(event.startedAt);
        const key = `${event.method} ${event.route} ${String(minute.getTime())}`;

        let row = routeMinutes.get(key);

        if (row === undefined) {
            row = {
                projectId,
                route: event.route,
                method: event.method,
                minute,
                requests: 0,
                clientErrors: 0,
                serverErrors: 0,
                durationSumUs: 0n,
                durationMaxUs: 0,
                latency: new Array<number>(BAND_COUNT).fill(0),
            };
            routeMinutes.set(key, row);
        }

        const band = bandFor(event.durationUs);

        row.requests += 1;
        row.clientErrors += event.statusCode >= 400 && event.statusCode < 500 ? 1 : 0;
        row.serverErrors += event.statusCode >= 500 ? 1 : 0;
        row.durationSumUs += BigInt(event.durationUs);
        row.durationMaxUs = Math.max(row.durationMaxUs, event.durationUs);
        row.latency[band] = (row.latency[band] ?? 0) + 1;
    }

    return [...routeMinutes.values()];
}

// Recomputes the minute from scratch, so running it again lands on the same rows.
export async function rollupMinute(minute: Date): Promise<number> {
    const from = floorToMinute(minute);
    const to = new Date(from.getTime() + 60_000);

    return prisma.$transaction(async (tx) => {
        await lockRollup(tx, ROLLUP_LOCKS.minute);

        const events = await tx.event.findMany({
            where: { startedAt: { gte: from, lt: to } },
            select: {
                projectId: true,
                route: true,
                method: true,
                statusCode: true,
                durationUs: true,
                startedAt: true,
            },
        });

        const byProject = new Map<string, RollupEvent[]>();

        for (const event of events) {
            const forProject = byProject.get(event.projectId) ?? [];

            forProject.push(event);
            byProject.set(event.projectId, forProject);
        }

        const rows = [...byProject].flatMap(([projectId, forProject]) =>
            rollEvents(projectId, forProject),
        );

        await tx.routeMinute.deleteMany({ where: { minute: from } });
        await tx.routeMinute.createMany({ data: rows });

        return rows.length;
    }, ROLLUP_TRANSACTION);
}

export function floorToHour(at: Date): Date {
    const hour = new Date(at);
    hour.setUTCMinutes(0, 0, 0);
    return hour;
}

export function floorToDay(at: Date): Date {
    const day = new Date(at);
    day.setUTCHours(0, 0, 0, 0);
    return day;
}

type Metrics = {
    requests: number;
    clientErrors: number;
    serverErrors: number;
    durationSumUs: bigint;
    durationMaxUs: number;
    latency: number[];
};

function emptyMetrics(): Metrics {
    return {
        requests: 0,
        clientErrors: 0,
        serverErrors: 0,
        durationSumUs: 0n,
        durationMaxUs: 0,
        latency: new Array<number>(BAND_COUNT).fill(0),
    };
}

// folds one bucket into another, histograms merge band by band so percentiles stay honest
function addMetrics(target: Metrics, source: Metrics): void {
    target.requests += source.requests;
    target.clientErrors += source.clientErrors;
    target.serverErrors += source.serverErrors;
    target.durationSumUs += source.durationSumUs;
    target.durationMaxUs = Math.max(target.durationMaxUs, source.durationMaxUs);
    for (let band = 0; band < BAND_COUNT; band += 1) {
        target.latency[band] = (target.latency[band] ?? 0) + (source.latency[band] ?? 0);
    }
}

type RouteMetrics = Metrics & {
    projectId: string;
    route: string;
    method: string;
};

function foldAggregateBuckets<TRow extends RouteMetrics>(
    sources: RouteMetrics[],
    makeRow: (base: RouteMetrics) => TRow,
): TRow[] {
    const rows = new Map<string, TRow>();

    for (const source of sources) {
        const key = `${source.projectId} ${source.method} ${source.route}`;
        let row = rows.get(key);

        if (row === undefined) {
            row = makeRow({
                projectId: source.projectId,
                route: source.route,
                method: source.method,
                ...emptyMetrics(),
            });
            rows.set(key, row);
        }

        addMetrics(row, source);
    }

    return [...rows.values()];
}

// fewer than stored means retention took some of the source rows
function requestsIn(rows: Metrics[]): number {
    return rows.reduce((sum, row) => sum + row.requests, 0);
}

export type RouteHourRow = Metrics & {
    projectId: string;
    route: string;
    method: string;
    hour: Date;
};

// Recomputes the hour from its minute rows, so running it again lands on the same rows.
export async function rollupHour(hour: Date): Promise<number> {
    const from = floorToHour(hour);
    const to = new Date(from.getTime() + 3_600_000);

    return prisma.$transaction(async (tx) => {
        await lockRollup(tx, ROLLUP_LOCKS.hour);

        const minutes = await tx.routeMinute.findMany({
            where: { minute: { gte: from, lt: to } },
        });
        const rows = foldAggregateBuckets<RouteHourRow>(minutes, (base) => ({
            ...base,
            hour: from,
        }));

        const stored = await tx.routeHour.aggregate({
            where: { hour: from },
            _sum: { requests: true },
        });
        if (requestsIn(rows) < (stored._sum.requests ?? 0)) return 0;

        await tx.routeHour.deleteMany({ where: { hour: from } });
        await tx.routeHour.createMany({ data: rows });

        return rows.length;
    }, ROLLUP_TRANSACTION);
}

export type RouteDayRow = Metrics & {
    projectId: string;
    route: string;
    method: string;
    day: Date;
};

// Recomputes the day from its hour rows, same shape one level up.
export async function rollupDay(day: Date): Promise<number> {
    const from = floorToDay(day);
    const to = new Date(from.getTime() + 86_400_000);

    return prisma.$transaction(async (tx) => {
        await lockRollup(tx, ROLLUP_LOCKS.day);

        const hours = await tx.routeHour.findMany({
            where: { hour: { gte: from, lt: to } },
        });
        const rows = foldAggregateBuckets<RouteDayRow>(hours, (base) => ({
            ...base,
            day: from,
        }));

        const stored = await tx.routeDay.aggregate({
            where: { day: from },
            _sum: { requests: true },
        });
        if (requestsIn(rows) < (stored._sum.requests ?? 0)) return 0;

        await tx.routeDay.deleteMany({ where: { day: from } });
        await tx.routeDay.createMany({ data: rows });

        return rows.length;
    }, ROLLUP_TRANSACTION);
}
