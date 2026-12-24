import { randomUUID } from "node:crypto";

import { scrub, type ErrorEvent, type RequestEvent } from "@visorhq/contract";

import { config } from "../config.ts";
import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { authenticateApiKey } from "./access.ts";
import { isPrismaError } from "./helpers.ts";
import { culpritOf, fingerprintOf, parseStack } from "./issues.ts";
import type { StackFrame } from "./issues.ts";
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

type PreparedError = {
    event: ErrorEvent;
    frames: StackFrame[];
    fingerprint: string;
    startedAt: Date;
};

function extent(times: Date[]): { earliest: Date; latest: Date } {
    const first = times[0];

    if (first === undefined) {
        throw new Error("Missing timestamps");
    }

    let earliest = first;
    let latest = first;

    for (const time of times) {
        if (time < earliest) earliest = time;
        if (time > latest) latest = time;
    }

    return { earliest, latest };
}

async function issueIdFor(
    tx: Prisma.TransactionClient,
    projectId: string,
    group: PreparedError[],
): Promise<string> {
    const first = group[0];

    if (first === undefined) {
        throw new Error("Missing error group");
    }

    const { earliest, latest } = extent(group.map((item) => item.startedAt));
    const rows = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO "Issue" (
            "id",
            "projectId",
            "fingerprint",
            "type",
            "message",
            "culprit",
            "status",
            "count",
            "firstSeenAt",
            "lastSeenAt",
            "alertDue"
        )
        VALUES (
            ${randomUUID()},
            ${projectId},
            ${first.fingerprint},
            ${first.event.type},
            ${first.event.message},
            ${scrub(culpritOf(first.frames, first.event.method, first.event.route))},
            'OPEN'::"IssueStatus",
            0,
            ${earliest},
            ${latest},
            'NEW_ISSUE'::"AlertKind"
        )
        ON CONFLICT ("projectId", "fingerprint")
        DO UPDATE SET "fingerprint" = EXCLUDED."fingerprint"
        RETURNING "id"
    `;
    const issueId = rows[0]?.id;

    if (issueId === undefined) {
        throw new Error("Issue insert did not return an id");
    }

    return issueId;
}

async function storeErrors(
    tx: Prisma.TransactionClient,
    projectId: string,
    errors: ErrorEvent[],
    offset: number,
    receivedAt: number,
): Promise<number> {
    const prepared = errors.map((event) => {
        const sanitizedEvent: ErrorEvent = {
            ...event,
            type: scrub(event.type).slice(0, 200),
            message: scrub(event.message).slice(0, 2000),
            stack: scrub(event.stack),
        };
        const frames = parseStack(sanitizedEvent.stack);

        return {
            event: sanitizedEvent,
            frames,
            fingerprint: fingerprintOf(
                sanitizedEvent.type,
                sanitizedEvent.message,
                frames,
                sanitizedEvent.method,
                sanitizedEvent.route,
            ),
            startedAt: trustedStartedAt(event.startedAt + offset, receivedAt),
        };
    });
    const groups = new Map<string, PreparedError[]>();

    for (const item of prepared) {
        const group = groups.get(item.fingerprint);
        if (group === undefined) groups.set(item.fingerprint, [item]);
        else group.push(item);
    }

    const issueIds = new Map<string, string>();

    for (const [fingerprint, group] of [...groups].sort(([left], [right]) =>
        left.localeCompare(right),
    )) {
        issueIds.set(fingerprint, await issueIdFor(tx, projectId, group));
    }

    const inserted = await tx.errorEvent.createManyAndReturn({
        data: prepared.map((item) => {
            const issueId = issueIds.get(item.fingerprint);

            if (issueId === undefined) {
                throw new Error("Missing issue for fingerprint");
            }

            return {
                id: item.event.id,
                projectId,
                issueId,
                route: item.event.route,
                method: item.event.method,
                type: item.event.type,
                message: item.event.message,
                stack: item.frames,
                startedAt: item.startedAt,
                receivedAt: new Date(receivedAt),
            };
        }),
        skipDuplicates: true,
        select: { id: true, issueId: true, startedAt: true },
    });
    const byIssue = new Map<string, Date[]>();

    for (const row of inserted) {
        const times = byIssue.get(row.issueId);
        if (times === undefined) byIssue.set(row.issueId, [row.startedAt]);
        else times.push(row.startedAt);
    }

    const received = new Date(receivedAt);

    for (const [issueId, times] of [...byIssue].sort(([left], [right]) =>
        left.localeCompare(right),
    )) {
        const { earliest, latest } = extent(times);

        await tx.$executeRaw`
            UPDATE "Issue"
            SET
                "count" = "count" + ${times.length},
                "firstSeenAt" = LEAST("firstSeenAt", ${earliest}),
                "lastSeenAt" = GREATEST("lastSeenAt", ${latest}),
                "status" = CASE
                    WHEN "status" = 'RESOLVED'::"IssueStatus" AND ${latest} > "resolvedAt"
                        THEN 'OPEN'::"IssueStatus"
                    ELSE "status"
                END,
                "regressedAt" = CASE
                    WHEN "status" = 'RESOLVED'::"IssueStatus" AND ${latest} > "resolvedAt"
                        THEN ${received}
                    ELSE "regressedAt"
                END,
                "alertDue" = CASE
                    WHEN "status" = 'RESOLVED'::"IssueStatus" AND ${latest} > "resolvedAt"
                        THEN 'REGRESSION'::"AlertKind"
                    ELSE "alertDue"
                END
            WHERE "id" = ${issueId}
        `;
    }

    return inserted.length;
}

export async function storeBatch(
    key: string,
    events: RequestEvent[],
    errors: ErrorEvent[],
    sentAt?: number,
): Promise<IngestResult> {
    const receivedAt = Date.now();
    const count = events.length + errors.length;
    const { apiKeyId, projectId, organizationId, dailyEventLimit, lastUsedAt } =
        await authenticateApiKey(key, "INGEST");
    ingestRateLimiter.consume(apiKeyId, count);
    const offset = clockOffset(sentAt, receivedAt);
    const limit = dailyEventLimit ?? config.INGEST_DAILY_EVENT_LIMIT;
    const startedAts = events.map((event) =>
        trustedStartedAt(event.startedAt + offset, receivedAt),
    );
    const late = lateMinutes(startedAts, receivedAt);

    // one transaction, so a failed insert never eats quota
    const storing = prisma.$transaction(async (tx) => {
        if (limit !== undefined) {
            await consumeDailyQuota(tx, organizationId, limit, count, receivedAt);
        }

        const storedEvents =
            events.length === 0
                ? 0
                : (
                      await tx.event.createMany({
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
                      })
                  ).count;

        if (late.length > 0) {
            await tx.lateMinute.createMany({
                data: late.map((minute) => ({ minute })),
                skipDuplicates: true,
            });
        }

        const storedErrors =
            errors.length === 0 ? 0 : await storeErrors(tx, projectId, errors, offset, receivedAt);

        return storedEvents + storedErrors;
    });
    const stored = await storing.catch(async (error: unknown) => {
        // when the project was deleted meanwhile, its key is gone too and this answers 401
        if (isPrismaError(error, "P2003") || isPrismaError(error, "P2010")) {
            await authenticateApiKey(key, "INGEST");
        }
        throw error;
    });

    if (lastUsedAt === null || receivedAt - lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS) {
        await prisma.apiKey.updateMany({
            where: { id: apiKeyId },
            data: { lastUsedAt: new Date(receivedAt) },
        });
    }

    return { received: count, stored };
}
