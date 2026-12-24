import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "../db.ts";
import { createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";
import { createRetentionJob, pruneOldData, type RetentionOptions } from "./retention.ts";

const DAY_MS = 86_400_000;
const now = new Date("2026-12-06T15:30:00.000Z");
const today = new Date("2026-12-06T00:00:00.000Z");
const options: RetentionOptions = { eventsDays: 7, minutesDays: 7, hoursDays: 90, daysDays: 365 };

function daysAgo(days: number): Date {
    return new Date(today.getTime() - days * DAY_MS);
}

const metrics = {
    route: "/users/:id",
    method: "GET",
    requests: 1,
    clientErrors: 0,
    serverErrors: 0,
    durationSumUs: 1000n,
    durationMaxUs: 1000,
    latency: [1],
};

describe("pruneOldData", () => {
    let projectId: string;

    beforeEach(async () => {
        await resetDatabase();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "checkout-api");
    });

    async function storeEvents(...startedAt: Date[]): Promise<void> {
        await prisma.event.createMany({
            data: startedAt.map((at) => ({
                id: randomUUID(),
                projectId,
                route: "/users/:id",
                method: "GET",
                statusCode: 200,
                durationUs: 1000,
                startedAt: at,
            })),
        });
    }

    it("deletes raw events older than the window and keeps the rest", async () => {
        await storeEvents(daysAgo(8), daysAgo(7.5), daysAgo(7), daysAgo(1), now);

        const pruned = await pruneOldData(options, now);

        expect(pruned.events).toBe(2);
        expect(await prisma.event.count()).toBe(3);
    });

    it("gives each rollup level its own window", async () => {
        await prisma.routeMinute.createMany({
            data: [daysAgo(8), daysAgo(6)].map((minute) => ({ projectId, minute, ...metrics })),
        });
        await prisma.routeHour.createMany({
            data: [daysAgo(91), daysAgo(89)].map((hour) => ({ projectId, hour, ...metrics })),
        });
        await prisma.routeDay.createMany({
            data: [daysAgo(366), daysAgo(365)].map((day) => ({ projectId, day, ...metrics })),
        });

        const pruned = await pruneOldData(options, now);

        expect(pruned).toEqual({
            events: 0,
            errors: 0,
            minutes: 1,
            hours: 1,
            days: 1,
            alerts: 0,
            deploys: 0,
        });
        expect((await prisma.routeMinute.findFirstOrThrow()).minute).toEqual(daysAgo(6));
        expect((await prisma.routeHour.findFirstOrThrow()).hour).toEqual(daysAgo(89));
        expect((await prisma.routeDay.findFirstOrThrow()).day).toEqual(daysAgo(365));
    });

    it("keeps deleting batch after batch until nothing old is left", async () => {
        await storeEvents(...Array.from({ length: 7 }, () => daysAgo(30)));

        const pruned = await pruneOldData({ ...options, batchSize: 2 }, now);

        expect(pruned.events).toBe(7);
        expect(await prisma.event.count()).toBe(0);
    });

    it("is harmless when two servers run it at once", async () => {
        await storeEvents(...Array.from({ length: 20 }, () => daysAgo(30)), now);

        const runs = await Promise.all([
            pruneOldData({ ...options, batchSize: 3 }, now),
            pruneOldData({ ...options, batchSize: 3 }, now),
        ]);

        expect(runs[0].events + runs[1].events).toBe(20);
        expect(await prisma.event.count()).toBe(1);
    });

    it("deletes old error events and keeps the issue", async () => {
        const issue = await prisma.issue.create({
            data: {
                projectId,
                fingerprint: "checkout-type-error",
                type: "TypeError",
                message: "Cannot read property of undefined",
                culprit: "POST /checkout",
                firstSeenAt: daysAgo(8),
                lastSeenAt: now,
            },
        });
        await prisma.errorEvent.createMany({
            data: [daysAgo(8), daysAgo(1)].map((startedAt) => ({
                id: randomUUID(),
                projectId,
                issueId: issue.id,
                route: "/checkout",
                method: "POST",
                type: "TypeError",
                message: "Cannot read property of undefined",
                stack: [],
                startedAt,
            })),
        });

        const pruned = await pruneOldData(options, now);

        expect(pruned.errors).toBe(1);
        expect(await prisma.errorEvent.count()).toBe(1);
        expect(await prisma.issue.count()).toBe(1);
    });

    it("answers a tick with how many rows it deleted", async () => {
        await storeEvents(daysAgo(30), daysAgo(30));
        const job = createRetentionJob({ ...options, intervalMs: 60_000 });

        expect(await job.tick(now)).toBe(2);
        expect(await job.tick(now)).toBe(0);
    });
});

describe("deploy history", () => {
    it("deletes deploys after the day window", async () => {
        await resetDatabase();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const projectId = await createProject(owner, organizationId, "checkout-api");
        await prisma.deploy.createMany({
            data: [366, 364].map((days) => ({
                projectId,
                version: `v${days}`,
                deployedAt: daysAgo(days),
            })),
        });

        expect((await pruneOldData(options, now)).deploys).toBe(1);
        expect((await prisma.deploy.findFirstOrThrow()).version).toBe("v364");
    });
});

describe("alert history", () => {
    it("deletes alerts after the hour window, but never one still going", async () => {
        await resetDatabase();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const projectId = await createProject(owner, organizationId, "checkout-api");
        const alert = { projectId, kind: "SLOW" as const };
        await prisma.alert.createMany({
            data: [
                { ...alert, startedAt: daysAgo(91), endedAt: daysAgo(91) },
                { ...alert, startedAt: daysAgo(91) },
                { ...alert, startedAt: daysAgo(1), endedAt: now },
            ],
        });

        expect((await pruneOldData(options, now)).alerts).toBe(1);
        expect(await prisma.alert.count()).toBe(2);
    });
});
