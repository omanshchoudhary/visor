import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { EVENT_CONTRACT_VERSION, type RequestEvent } from "@visorhq/contract";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { createApiKey, createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

type Target = {
    organizationId: string;
    projectId: string;
    key: string;
    apiKeyId: string;
};

async function setUpProject(): Promise<Target> {
    const owner = await signUp("owner@example.com");
    const organizationId = await createOrganization(owner, "Acme");
    const projectId = await createProject(owner, organizationId, "checkout-api");
    const apiKey = await createApiKey(owner, organizationId, projectId);

    return { organizationId, projectId, key: apiKey.key, apiKeyId: apiKey.id };
}

function event(overrides: Partial<RequestEvent> = {}): RequestEvent {
    return {
        id: randomUUID(),
        route: "/users/:id",
        method: "GET",
        statusCode: 200,
        durationUs: 12_500,
        startedAt: Date.now(),
        ...overrides,
    };
}

function send(
    key: string,
    events: RequestEvent[],
    version = EVENT_CONTRACT_VERSION,
    sentAt?: number,
) {
    return request(app)
        .post("/api/ingest")
        .set("Authorization", `Bearer ${key}`)
        .send({ version, sentAt, events });
}

describe("POST /api/ingest", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("stores a batch against the project the key belongs to", async () => {
        const { key, projectId } = await setUpProject();
        const events = [event(), event({ route: "/orders", method: "POST", statusCode: 201 })];

        const response = await send(key, events);
        const stored = await prisma.event.findMany({ orderBy: { route: "asc" } });

        expect(response.status).toBe(202);
        expect(response.body).toEqual({ received: 2, stored: 2 });
        expect(stored).toHaveLength(2);
        expect(stored[0]).toMatchObject({
            projectId,
            route: "/orders",
            method: "POST",
            statusCode: 201,
        });
        expect(stored[1]?.durationUs).toBe(12_500);
    });

    it("counts a replayed batch once", async () => {
        const { key } = await setUpProject();
        const events = [event(), event()];

        const first = await send(key, events);
        const second = await send(key, events);

        expect(first.body).toEqual({ received: 2, stored: 2 });
        expect(second.status).toBe(202);
        expect(second.body).toEqual({ received: 2, stored: 0 });
        expect(await prisma.event.count()).toBe(2);
    });

    it("stores only the events it has not seen before", async () => {
        const { key } = await setUpProject();
        const seen = event();

        await send(key, [seen]);
        const response = await send(key, [seen, event()]);

        expect(response.body).toEqual({ received: 2, stored: 1 });
        expect(await prisma.event.count()).toBe(2);
    });

    it("records when the key was last used", async () => {
        const { key, apiKeyId } = await setUpProject();
        const before = await prisma.apiKey.findUniqueOrThrow({
            where: { id: apiKeyId },
            select: { lastUsedAt: true },
        });

        await send(key, [event()]);
        const after = await prisma.apiKey.findUniqueOrThrow({
            where: { id: apiKeyId },
            select: { lastUsedAt: true },
        });

        expect(before.lastUsedAt).toBeNull();
        expect(after.lastUsedAt).not.toBeNull();
    });

    it("distrusts a host clock that is far out", async () => {
        const { key } = await setUpProject();
        const wayAhead = Date.now() + 365 * 24 * 60 * 60 * 1000;

        await send(key, [event({ startedAt: wayAhead })]);
        const stored = await prisma.event.findFirstOrThrow();

        expect(stored.startedAt.getTime()).toBeLessThan(Date.now() + 60_000);
    });

    it("keeps a host clock that is close enough", async () => {
        const { key } = await setUpProject();
        const slightlyBehind = Date.now() - 30_000;

        await send(key, [event({ startedAt: slightlyBehind })]);
        const stored = await prisma.event.findFirstOrThrow();

        expect(stored.startedAt.getTime()).toBe(slightlyBehind);
    });

    it("corrects a host clock that is hours off using sentAt", async () => {
        const { key } = await setUpProject();
        const skew = 2 * 60 * 60 * 1000;
        const sentAt = Date.now() + skew;

        await send(key, [event({ startedAt: sentAt - 4000 })], EVENT_CONTRACT_VERSION, sentAt);
        const stored = await prisma.event.findFirstOrThrow();

        // the 4s the event waited in the queue survives the correction
        expect(Math.abs(stored.startedAt.getTime() - (Date.now() - 4000))).toBeLessThan(1000);
    });

    it("corrects a host clock that is behind using sentAt", async () => {
        const { key } = await setUpProject();
        const sentAt = Date.now() - 10 * 60 * 1000;

        await send(key, [event({ startedAt: sentAt - 1000 })], EVENT_CONTRACT_VERSION, sentAt);
        const stored = await prisma.event.findFirstOrThrow();

        expect(Math.abs(stored.startedAt.getTime() - (Date.now() - 1000))).toBeLessThan(1000);
    });

    it("leaves a small offset alone as network delay", async () => {
        const { key } = await setUpProject();
        const startedAt = Date.now() - 2000;

        await send(key, [event({ startedAt })], EVENT_CONTRACT_VERSION, Date.now() - 3000);
        const stored = await prisma.event.findFirstOrThrow();

        expect(stored.startedAt.getTime()).toBe(startedAt);
    });

    it("caps a duration too long for the column instead of dropping the batch", async () => {
        const { key } = await setUpProject();

        const response = await send(key, [event({ durationUs: 3_000_000_000 }), event()]);
        const longest = await prisma.event.findFirstOrThrow({ orderBy: { durationUs: "desc" } });

        expect(response.status).toBe(202);
        expect(await prisma.event.count()).toBe(2);
        expect(longest.durationUs).toBe(2_147_483_647);
    });

    it("rejects a read key", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const projectId = await createProject(owner, organizationId, "checkout-api");
        const readKey = await createApiKey(owner, organizationId, projectId, "READ");

        const response = await send(readKey.key, [event()]);

        expect(response.status).toBe(401);
        expect(await prisma.event.count()).toBe(0);
    });

    it("rejects a revoked key", async () => {
        const { key, apiKeyId } = await setUpProject();
        await prisma.apiKey.update({
            where: { id: apiKeyId },
            data: { revokedAt: new Date() },
        });

        const response = await send(key, [event()]);

        expect(response.status).toBe(401);
        expect(await prisma.event.count()).toBe(0);
    });

    it("rejects an unknown key", async () => {
        await setUpProject();

        const response = await send("visor_ingest_nope", [event()]);

        expect(response.status).toBe(401);
    });

    it("rejects a request with no key", async () => {
        await setUpProject();

        const response = await request(app)
            .post("/api/ingest")
            .send({ events: [event()] });

        expect(response.status).toBe(401);
    });

    it("rejects a malformed event", async () => {
        const { key } = await setUpProject();

        const response = await send(key, [event({ statusCode: 9000 })]);

        expect(response.status).toBe(400);
        expect(await prisma.event.count()).toBe(0);
    });

    it("rejects an unsupported event contract version", async () => {
        const { key } = await setUpProject();

        const response = await send(key, [event()], EVENT_CONTRACT_VERSION + 1);

        expect(response.status).toBe(400);
        expect(await prisma.event.count()).toBe(0);
    });

    it("rejects an empty batch", async () => {
        const { key } = await setUpProject();

        const response = await send(key, []);

        expect(response.status).toBe(400);
    });

    it("refuses a key that outruns its rate limit", async () => {
        const { key } = await setUpProject();
        const batch = () =>
            send(
                key,
                Array.from({ length: 100 }, () => event()),
            );

        await batch();
        await batch();
        const response = await batch();

        expect(response.status).toBe(429);
        expect(response.headers["retry-after"]).toBe("1");
        expect(await prisma.event.count()).toBe(200);
    });

    it("has no daily quota by default", async () => {
        const { key } = await setUpProject();

        for (let batch = 0; batch < 3; batch += 1) {
            expect((await send(key, [event(), event()])).status).toBe(202);
        }
        expect(await prisma.orgDailyUsage.count()).toBe(0);
    });

    it("refuses batches once the org reaches its daily quota", async () => {
        const { key, organizationId } = await setUpProject();
        await prisma.organization.update({
            where: { id: organizationId },
            data: { dailyEventLimit: 2 },
        });

        expect((await send(key, [event(), event()])).status).toBe(202);
        const response = await send(key, [event()]);

        expect(response.status).toBe(429);
        expect(response.body).toEqual({ error: "Daily event quota reached" });
        const retryAfter = Number(response.headers["retry-after"]);
        expect(retryAfter).toBeGreaterThan(0);
        expect(retryAfter).toBeLessThanOrEqual(24 * 60 * 60);
        expect(await prisma.event.count()).toBe(2);
    });

    it("lets the batch that crosses the quota through, then refuses", async () => {
        const { key, organizationId } = await setUpProject();
        await prisma.organization.update({
            where: { id: organizationId },
            data: { dailyEventLimit: 3 },
        });

        expect((await send(key, [event(), event()])).status).toBe(202);
        expect((await send(key, [event(), event()])).status).toBe(202);
        expect((await send(key, [event()])).status).toBe(429);

        const usage = await prisma.orgDailyUsage.findFirstOrThrow();
        expect(usage.events).toBe(4);
    });

    it("shares the quota across every project in the org", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const first = await createApiKey(
            owner,
            organizationId,
            await createProject(owner, organizationId, "checkout-api"),
        );
        const second = await createApiKey(
            owner,
            organizationId,
            await createProject(owner, organizationId, "billing-api"),
        );
        await prisma.organization.update({
            where: { id: organizationId },
            data: { dailyEventLimit: 2 },
        });

        expect((await send(first.key, [event(), event()])).status).toBe(202);
        expect((await send(second.key, [event()])).status).toBe(429);
    });

    it("starts a fresh quota each utc day", async () => {
        const { key, organizationId } = await setUpProject();
        await prisma.organization.update({
            where: { id: organizationId },
            data: { dailyEventLimit: 2 },
        });
        await prisma.orgDailyUsage.create({
            data: {
                organizationId,
                day: new Date(Date.now() - 24 * 60 * 60 * 1000),
                events: 2,
            },
        });

        expect((await send(key, [event()])).status).toBe(202);
    });

    it("deletes events with the project", async () => {
        const { key, projectId } = await setUpProject();
        await send(key, [event()]);

        await prisma.project.delete({ where: { id: projectId } });

        expect(await prisma.event.count()).toBe(0);
    });
});
