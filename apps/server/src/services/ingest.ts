import type { RequestEvent } from "@visorhq/contract";

import { prisma } from "../db.ts";
import { authenticateApiKey } from "./access.ts";
import { ingestRateLimiter } from "./rate-limit.ts";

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

export async function storeBatch(
    key: string,
    events: RequestEvent[],
    sentAt?: number,
): Promise<IngestResult> {
    const receivedAt = Date.now();
    const { apiKeyId, projectId } = await authenticateApiKey(key, "INGEST");
    ingestRateLimiter.consume(apiKeyId, events.length);
    const offset = clockOffset(sentAt, receivedAt);

    const result = await prisma.event.createMany({
        data: events.map((event) => ({
            id: event.id,
            projectId,
            route: event.route,
            method: event.method,
            statusCode: event.statusCode,
            durationUs: event.durationUs,
            startedAt: trustedStartedAt(event.startedAt + offset, receivedAt),
        })),
        skipDuplicates: true,
    });

    await prisma.apiKey.update({
        where: { id: apiKeyId },
        data: { lastUsedAt: new Date(receivedAt) },
    });

    return {
        received: events.length,
        stored: result.count,
    };
}
