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

const HOUR_MS = 3_600_000;

type Bucket = { bucket: Date };

// a complete day had its minutes rolled, even if they are deleted by now
function minutesBehind(from: Date, to: Date): Promise<Bucket[]> {
    return prisma.$queryRaw`
        SELECT "bucket"
        FROM (
            SELECT "bucket", "events",
                sum("events") OVER (PARTITION BY date_trunc('day', "bucket", 'UTC')) AS "dayEvents"
            FROM (
                SELECT date_trunc('minute', "startedAt", 'UTC') AS "bucket", count(*) AS "events"
                FROM "Event"
                WHERE "startedAt" >= ${from} AND "startedAt" < ${to}
                GROUP BY 1
            ) AS "minutes"
        ) AS "source"
        WHERE "events" > coalesce(
                (SELECT sum("requests") FROM "RouteMinute" WHERE "minute" = "bucket"), 0
            )
            AND "dayEvents" > coalesce(
                (SELECT sum("requests") FROM "RouteDay" WHERE "day" = date_trunc('day', "bucket", 'UTC')), 0
            )
        ORDER BY 1
    `;
}

function hoursBehind(from: Date, to: Date): Promise<Bucket[]> {
    return prisma.$queryRaw`
        SELECT "bucket"
        FROM (
            SELECT date_trunc('hour', "minute", 'UTC') AS "bucket", sum("requests") AS "total"
            FROM "RouteMinute"
            WHERE "minute" >= ${from} AND "minute" < ${to}
            GROUP BY 1
        ) AS "source"
        WHERE "total" > coalesce(
            (SELECT sum("requests") FROM "RouteHour" WHERE "hour" = "bucket"), 0
        )
        ORDER BY 1
    `;
}

function daysBehind(from: Date, to: Date): Promise<Bucket[]> {
    return prisma.$queryRaw`
        SELECT "bucket"
        FROM (
            SELECT date_trunc('day', "hour", 'UTC') AS "bucket", sum("requests") AS "total"
            FROM "RouteHour"
            WHERE "hour" >= ${from} AND "hour" < ${to}
            GROUP BY 1
        ) AS "source"
        WHERE "total" > coalesce(
            (SELECT sum("requests") FROM "RouteDay" WHERE "day" = "bucket"), 0
        )
        ORDER BY 1
    `;
}

export async function catchUp(now: Date, since = new Date(0)): Promise<Date[]> {
    const levels = [
        { behind: minutesBehind, roll: rollupMinute, to: floorToMinute(now) },
        { behind: hoursBehind, roll: rollupHour, to: floorToHour(now) },
        { behind: daysBehind, roll: rollupDay, to: floorToDay(now) },
    ];
    const unfinished: Date[] = [];

    for (const { behind, roll, to } of levels) {
        for (const { bucket } of await behind(since, to)) {
            try {
                await roll(bucket);
            } catch (error) {
                logger.error({ err: error, bucket }, "catch-up couldn't roll a bucket");
                unfinished.push(floorToDay(bucket));
            }
        }
    }

    return unfinished;
}

export function createCatchUp(): (now?: Date) => Promise<Date[]> {
    let since: Date | undefined;
    let inFlight: Promise<Date[]> | undefined;

    async function run(now: Date): Promise<Date[]> {
        const unfinished = await catchUp(now, since);
        if (unfinished.length === 0) since = floorToDay(new Date(now.getTime() - 2 * HOUR_MS));

        return unfinished;
    }

    return (now = new Date()) => {
        inFlight ??= run(now).finally(() => {
            inFlight = undefined;
        });

        return inFlight;
    };
}
