import { config } from "../config.ts";
import { prisma } from "../db.ts";
import { Prisma } from "../generated/prisma/client.ts";
import { requireMembership } from "./access.ts";
import { requireProject } from "./projects.ts";
import { BAND_COUNT, LATENCY_BANDS, floorToHour, floorToMinute, percentile } from "./rollup.ts";

export const RANGES = ["1h", "24h", "7d", "30d"] as const;
export type Range = (typeof RANGES)[number];

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
// sdks send every 5 seconds, so the last events of a minute come in after it closed
const SEND_DELAY_MS = 15_000;

type Source = "minute" | "hour";

type Plan = {
    lengthMs: number;
    bucketMs: number; // chart resolution, matched to the range
    source: Source;
};

export const PLANS: Record<Range, Plan> = {
    "1h": { lengthMs: HOUR_MS, bucketMs: MINUTE_MS, source: "minute" },
    "24h": { lengthMs: 24 * HOUR_MS, bucketMs: 15 * MINUTE_MS, source: "minute" },
    "7d": { lengthMs: 7 * 24 * HOUR_MS, bucketMs: HOUR_MS, source: "hour" },
    "30d": { lengthMs: 30 * 24 * HOUR_MS, bucketMs: 4 * HOUR_MS, source: "hour" },
};

// fixed identifiers only, never user input
const TABLES: Record<Source, { table: Prisma.Sql; column: Prisma.Sql }> = {
    minute: { table: Prisma.raw('"RouteMinute"'), column: Prisma.raw('"minute"') },
    hour: { table: Prisma.raw('"RouteHour"'), column: Prisma.raw('"hour"') },
};

const BAND_SUMS = Prisma.raw(
    Array.from(
        { length: BAND_COUNT },
        (_, band) => `sum("latency"[${band + 1}])::bigint AS "b${band}"`,
    ).join(", "),
);

export type Summary = {
    requests: number;
    errorRate: number; // share of requests that answered 5xx
    p50: number; // ms
    p95: number;
    p99: number;
};

export type Overview = Summary & {
    previous: Summary;
};

export type SeriesPoint = {
    t: string;
    requests: number;
    errors: number;
    p50: number;
    p95: number;
};

export type RouteStat = Summary & {
    route: string;
    method: string;
};

export type RouteDetail = RouteStat & {
    series: SeriesPoint[];
    statuses: { status: "success" | "4xx" | "5xx"; count: number }[];
    latencyBuckets: { upToMs: number | null; count: number }[];
};

type Totals = {
    requests: number;
    clientErrors: number;
    serverErrors: number;
    maxUs: number;
    latency: number[];
};

type Row = Record<string, bigint | number | string | null> & {
    key: string | number | null;
};

type Window = { from: Date; to: Date };

type RouteFilter = { method: string; route: string };

function emptyTotals(): Totals {
    return {
        requests: 0,
        clientErrors: 0,
        serverErrors: 0,
        maxUs: 0,
        latency: new Array<number>(BAND_COUNT).fill(0),
    };
}

function addRow(totals: Totals, row: Row): void {
    totals.requests += Number(row.requests ?? 0);
    totals.clientErrors += Number(row.clientErrors ?? 0);
    totals.serverErrors += Number(row.serverErrors ?? 0);
    totals.maxUs = Math.max(totals.maxUs, Number(row.maxUs ?? 0));
    for (let band = 0; band < BAND_COUNT; band += 1) {
        totals.latency[band] = (totals.latency[band] ?? 0) + Number(row[`b${band}`] ?? 0);
    }
}

function ms(totals: Totals, quantile: number): number {
    return percentile(totals.latency, quantile, totals.maxUs) / 1000;
}

function summarize(totals: Totals): Summary {
    return {
        requests: totals.requests,
        errorRate: totals.requests === 0 ? 0 : totals.serverErrors / totals.requests,
        p50: ms(totals, 0.5),
        p95: ms(totals, 0.95),
        p99: ms(totals, 0.99),
    };
}

// hour rows only exist for closed, rolled hours, so the last stretch is read from minutes
function slices(source: Source, window: Window, now: Date): { source: Source; window: Window }[] {
    if (source === "minute") return [{ source, window }];

    const cut = new Date(
        Math.min(
            window.to.getTime(),
            Math.max(window.from.getTime(), floorToHour(now).getTime() - HOUR_MS),
        ),
    );

    return [
        { source: "hour" as const, window: { from: window.from, to: cut } },
        { source: "minute" as const, window: { from: cut, to: window.to } },
    ].filter((slice) => slice.window.from < slice.window.to);
}

function summariesByKey(rows: Row[]): Map<string, Summary> {
    return new Map(
        rows.map((row) => {
            const totals = emptyTotals();
            addRow(totals, row);

            return [String(row.key), summarize(totals)];
        }),
    );
}

// every project at once, for the alert check
export async function summariesByProject(window: Window): Promise<Map<string, Summary>> {
    const rows = await prisma.$queryRaw<Row[]>`
        SELECT "projectId" AS "key",
            sum("requests")::bigint AS "requests",
            sum("clientErrors")::bigint AS "clientErrors",
            sum("serverErrors")::bigint AS "serverErrors",
            max("durationMaxUs")::bigint AS "maxUs",
            ${BAND_SUMS}
        FROM "RouteMinute"
        WHERE "minute" >= ${window.from} AND "minute" < ${window.to}
        GROUP BY 1
    `;

    return summariesByKey(rows);
}

// several stretches of one project at once, for comparing deploys
export async function summariesByWindow(
    projectId: string,
    windows: (Window & { key: string })[],
): Promise<Map<string, Summary>> {
    const rows = await prisma.$queryRaw<Row[]>`
        SELECT "window"."key" AS "key",
            sum("requests")::bigint AS "requests",
            sum("clientErrors")::bigint AS "clientErrors",
            sum("serverErrors")::bigint AS "serverErrors",
            max("durationMaxUs")::bigint AS "maxUs",
            ${BAND_SUMS}
        FROM unnest(
            ${windows.map((window) => window.key)}::text[],
            ${windows.map((window) => window.from.toISOString())}::timestamptz[],
            ${windows.map((window) => window.to.toISOString())}::timestamptz[]
        ) AS "window"("key", "from", "to")
        JOIN "RouteMinute"
            ON "projectId" = ${projectId}
            AND "minute" >= "window"."from"
            AND "minute" < "window"."to"
        GROUP BY 1
    `;

    return summariesByKey(rows);
}

type GroupBy = { kind: "none" } | { kind: "bucket"; bucketMs: number } | { kind: "route" };

async function aggregate(
    projectId: string,
    source: Source,
    window: Window,
    groupBy: GroupBy,
    filter?: RouteFilter,
): Promise<Row[]> {
    const { table, column } = TABLES[source];
    const routeFilter = filter
        ? Prisma.sql`AND "method" = ${filter.method} AND "route" = ${filter.route}`
        : Prisma.empty;
    const key =
        groupBy.kind === "bucket"
            ? Prisma.sql`(floor(extract(epoch from ${column}) * 1000 / ${groupBy.bucketMs}::numeric) * ${groupBy.bucketMs}::numeric)::bigint`
            : groupBy.kind === "route"
              ? Prisma.sql`"method" || ' ' || "route"`
              : Prisma.sql`NULL::text`;

    return prisma.$queryRaw<Row[]>`
        SELECT ${key} AS "key",
            sum("requests")::bigint AS "requests",
            sum("clientErrors")::bigint AS "clientErrors",
            sum("serverErrors")::bigint AS "serverErrors",
            max("durationMaxUs")::bigint AS "maxUs",
            ${BAND_SUMS}
        FROM ${table}
        WHERE "projectId" = ${projectId}
            AND ${column} >= ${window.from}
            AND ${column} < ${window.to}
            ${routeFilter}
        GROUP BY 1
    `;
}

async function collect(
    projectId: string,
    plan: Plan,
    window: Window,
    groupBy: GroupBy,
    now: Date,
    filter?: RouteFilter,
): Promise<Map<string, Totals>> {
    const results = await Promise.all(
        slices(plan.source, window, now).map((slice) =>
            aggregate(projectId, slice.source, slice.window, groupBy, filter),
        ),
    );
    const merged = new Map<string, Totals>();

    for (const row of results.flat()) {
        const key = String(row.key);
        const totals = merged.get(key) ?? emptyTotals();
        addRow(totals, row);
        merged.set(key, totals);
    }

    return merged;
}

export function windowFor(range: Range, now: Date): Window {
    return { from: new Date(now.getTime() - PLANS[range].lengthMs), to: now };
}

async function total(
    projectId: string,
    range: Range,
    window: Window,
    now: Date,
    filter?: RouteFilter,
): Promise<Totals> {
    const rows = await collect(projectId, PLANS[range], window, { kind: "none" }, now, filter);

    return [...rows.values()][0] ?? emptyTotals();
}

async function series(
    projectId: string,
    range: Range,
    now: Date,
    filter?: RouteFilter,
): Promise<SeriesPoint[]> {
    const plan = PLANS[range];
    const floorToBucket = (at: number) => Math.floor(at / plan.bucketMs) * plan.bucketMs;
    const window = windowFor(range, now);
    const first = floorToBucket(window.from.getTime());
    const rolled = floorToMinute(
        new Date(now.getTime() - config.ROLLUP_INTERVAL_MS - SEND_DELAY_MS),
    );
    const rows = await collect(
        projectId,
        plan,
        { from: new Date(first), to: window.to },
        { kind: "bucket", bucketMs: plan.bucketMs },
        now,
        filter,
    );
    const points: SeriesPoint[] = [];
    const open = floorToBucket(rolled.getTime());
    const busy = [...rows.keys()].map(Number);
    const justStarted = busy.length > 0 && Math.min(...busy) >= open;
    // half a bucket looks like traffic died, unless it holds the first requests there are
    const end = justStarted ? Math.max(...busy) + plan.bucketMs : open;

    // empty buckets still get a point, so charts show quiet stretches as zero
    for (let at = first; at < end; at += plan.bucketMs) {
        const totals = rows.get(String(at)) ?? emptyTotals();
        points.push({
            t: new Date(at).toISOString(),
            requests: totals.requests,
            errors: totals.serverErrors,
            p50: ms(totals, 0.5),
            p95: ms(totals, 0.95),
        });
    }

    return points;
}

export async function authorize(actorUserId: string, organizationId: string, projectId: string) {
    await requireMembership(actorUserId, organizationId, "VIEWER");
    await requireProject(organizationId, projectId);
}

export async function getOverview(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    range: Range,
    now = new Date(),
): Promise<Overview> {
    await authorize(actorUserId, organizationId, projectId);

    return readOverview(projectId, range, now);
}

export async function readOverview(
    projectId: string,
    range: Range,
    now = new Date(),
): Promise<Overview> {
    const window = windowFor(range, now);
    const length = PLANS[range].lengthMs;
    const previousWindow = { from: new Date(window.from.getTime() - length), to: window.from };
    const [current, previous] = await Promise.all([
        total(projectId, range, window, now),
        total(projectId, range, previousWindow, now),
    ]);

    return { ...summarize(current), previous: summarize(previous) };
}

export async function getSeries(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    range: Range,
    now = new Date(),
): Promise<SeriesPoint[]> {
    await authorize(actorUserId, organizationId, projectId);

    return series(projectId, range, now);
}

export async function listRouteStats(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    range: Range,
    now = new Date(),
): Promise<RouteStat[]> {
    await authorize(actorUserId, organizationId, projectId);

    return readRouteStats(projectId, range, now);
}

export async function readRouteStats(
    projectId: string,
    range: Range,
    now = new Date(),
): Promise<RouteStat[]> {
    const rows = await collect(
        projectId,
        PLANS[range],
        windowFor(range, now),
        { kind: "route" },
        now,
    );

    return [...rows]
        .map(([key, totals]) => {
            const space = key.indexOf(" ");

            return {
                method: key.slice(0, space),
                route: key.slice(space + 1),
                ...summarize(totals),
            };
        })
        .sort((a, b) => b.requests - a.requests);
}

export async function getRouteDetail(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    filter: RouteFilter,
    range: Range,
    now = new Date(),
): Promise<RouteDetail> {
    await authorize(actorUserId, organizationId, projectId);

    return readRouteDetail(projectId, filter, range, now);
}

export async function readRouteDetail(
    projectId: string,
    filter: RouteFilter,
    range: Range,
    now = new Date(),
): Promise<RouteDetail> {
    const [totals, points] = await Promise.all([
        total(projectId, range, windowFor(range, now), now, filter),
        series(projectId, range, now, filter),
    ]);

    return {
        ...filter,
        ...summarize(totals),
        series: points,
        statuses: [
            {
                status: "success",
                count: totals.requests - totals.clientErrors - totals.serverErrors,
            },
            { status: "4xx", count: totals.clientErrors },
            { status: "5xx", count: totals.serverErrors },
        ],
        latencyBuckets: totals.latency.map((count, band) => {
            const edge = LATENCY_BANDS[band];

            return { upToMs: edge === undefined ? null : edge / 1000, count };
        }),
    };
}
