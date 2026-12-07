import type { RequestEvent } from "@visorhq/contract";

import { config } from "../config.ts";
import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { authenticateApiKey } from "./access.ts";
import { ingestRateLimiter } from "./rate-limit.ts";
import { floorToMinute } from "./rollup.ts";

export type IngestResult = {
    received: number; // events in the batch
    stored: number; // rows actually written, lower when a batch is replayed
};

// how far a host clock may drift before we stop believing it
const MAX_CLOCK_SKEW_MS = 60 * 60 * 1000;
// below this the gap is network delay, not a wrong clock
const CLOCK_OFFSET_THRESHOLD_MS = 5000;

function clockOffset(sentAt: number | undefined, receivedAt: number): number {
    if (sentAt === undefined) return 0;

    const offset = receivedAt - sentAt;

    return Math.abs(offset) > CLOCK_OFFSET_THRESHOLD_MS ? offset : 0;
}

function trustedStartedAt(startedAt: number, receivedAt: number): Date {
    const drift = Math.abs(receivedAt - startedAt);

    return new Date(drift > MAX_CLOCK_SKEW_MS ? receivedAt : startedAt);
}

function secondsUntilUtcMidnight(now: number): number {
    const midnight = new Date(now);
    midnight.setUTCHours(24, 0, 0, 0);

    return Math.ceil((midnight.getTime() - now) / 1000);
}

const LAST_USED_THROTTLE_MS = 60_000;
const MINUTE_MS = 60_000;

// minutes the scheduler has already rolled for the last time, a margin of one minute early
function lateMinutes(startedAts: Date[], receivedAt: number): Date[] {
    const settled =
        floorToMinute(new Date(receivedAt)).getTime() - (config.ROLLUP_LAG_MINUTES - 1) * MINUTE_MS;
    const minutes = new Set<number>();

    for (const startedAt of startedAts) {
        const minute = floorToMinute(startedAt).getTime();
        if (minute < settled) minutes.add(minute);
    }

    return [...minutes].map((minute) => new Date(minute));
}

async function consumeDailyQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    limit: number,
    count: number,
    now: number,
): Promise<void> {
    const day = new Date(now).toISOString().slice(0, 10);
    // the add only lands while the org is under its limit, so racing batches cannot both slip past
    const rows = await tx.$queryRaw<{ events: number }[]>`
        INSERT INTO "OrgDailyUsage" ("organizationId", "day", "events")
        VALUES (${organizationId}, ${day}::date, ${count})
        ON CONFLICT ("organizationId", "day")
        DO UPDATE SET "events" = "OrgDailyUsage"."events" + EXCLUDED."events"
        WHERE "OrgDailyUsage"."events" < ${limit}
        RETURNING "events"
    `;

    if (rows.length === 0) {
        throw new HttpError(429, "Daily event quota reached", secondsUntilUtcMidnight(now));
    }
}

export async function storeBatch(
    key: string,
    events: RequestEvent[],
    sentAt?: number,
): Promise<IngestResult> {
    const receivedAt = Date.now();
    const { apiKeyId, projectId, organizationId, dailyEventLimit, lastUsedAt } =
        await authenticateApiKey(key, "INGEST");
    ingestRateLimiter.consume(apiKeyId, events.length);
    const offset = clockOffset(sentAt, receivedAt);
    const limit = dailyEventLimit ?? config.INGEST_DAILY_EVENT_LIMIT;
    const startedAts = events.map((event) =>
        trustedStartedAt(event.startedAt + offset, receivedAt),
    );
    const late = lateMinutes(startedAts, receivedAt);

    // one transaction, so a failed insert never eats quota
    const result = await prisma.$transaction(async (tx) => {
        if (limit !== undefined) {
            await consumeDailyQuota(tx, organizationId, limit, events.length, receivedAt);
        }

        const stored = await tx.event.createMany({
            data: events.map((event, index) => ({
                id: event.id,
                projectId,
                route: event.route,
                method: event.method,
                statusCode: event.statusCode,
                durationUs: event.durationUs,
                startedAt: startedAts[index] ?? new Date(receivedAt),
            })),
            skipDuplicates: true,
        });

        if (late.length > 0) {
            await tx.lateMinute.createMany({
                data: late.map((minute) => ({ minute })),
                skipDuplicates: true,
            });
        }

        return stored;
    });

    if (lastUsedAt === null || receivedAt - lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS) {
        await prisma.apiKey.update({
            where: { id: apiKeyId },
            data: { lastUsedAt: new Date(receivedAt) },
        });
    }

    return {
        received: events.length,
        stored: result.count,
    };
}
