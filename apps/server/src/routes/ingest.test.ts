import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { EVENT_CONTRACT_VERSION, type ErrorEvent, type RequestEvent } from "@visorhq/contract";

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

const ERROR_STACK = [
    "TypeError: nope",
    "    at charge (src/checkout.ts:10:4)",
    "    at pay (node_modules/lib/index.js:2:2)",
].join("\n");

function errorEvent(overrides: Partial<ErrorEvent> = {}): ErrorEvent {
    return {
        id: randomUUID(),
        route: "/checkout",
        method: "POST",
        type: "TypeError",
        message: "nope",
        stack: ERROR_STACK,
        startedAt: Date.now(),
        ...overrides,
    };
}

function send(
    key: string,
    events: RequestEvent[],
    version = EVENT_CONTRACT_VERSION,
    sentAt?: number,
    errors?: ErrorEvent[],
) {
    return request(app)
        .post("/api/ingest")
        .set("Authorization", `Bearer ${key}`)
        .send({
            version,
            sentAt,
            events,
            ...(errors === undefined ? {} : { errors }),
        });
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

    it("counts an empty route as the root instead of dropping the batch", async () => {
        const { key } = await setUpProject();

        const response = await send(
            key,
            [event({ route: "" }), event()],
            EVENT_CONTRACT_VERSION,
            Date.now(),
            [errorEvent({ route: "" })],
        );

        expect(response.status).toBe(202);
        expect(await prisma.event.count({ where: { route: "/" } })).toBe(1);
        expect(await prisma.event.count()).toBe(2);
        expect(await prisma.errorEvent.count({ where: { route: "/" } })).toBe(1);
    });

    it("takes any status code express can answer with", async () => {
        const { key } = await setUpProject();

        const response = await send(key, [event({ statusCode: 999 }), event()]);

        expect(response.status).toBe(202);
        expect(await prisma.event.count()).toBe(2);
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

    it("stores an error-only batch as an issue", async () => {
        const { key, projectId } = await setUpProject();
        const startedAt = Date.now() - 2_000;

        const response = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ startedAt }),
        ]);
        const issue = await prisma.issue.findFirstOrThrow();
        const stored = await prisma.errorEvent.findFirstOrThrow();

        expect(response.status).toBe(202);
        expect(response.body).toEqual({ received: 1, stored: 1 });
        expect(issue).toMatchObject({
            projectId,
            type: "TypeError",
            message: "nope",
            culprit: "charge (src/checkout.ts)",
            status: "OPEN",
            count: 1,
        });
        expect(issue.firstSeenAt.getTime()).toBe(startedAt);
        expect(issue.lastSeenAt.getTime()).toBe(startedAt);
        expect(stored.issueId).toBe(issue.id);
        expect(stored.stack).toEqual([
            { function: "charge", file: "src/checkout.ts", line: 10, column: 4, app: true },
            {
                function: "pay",
                file: "node_modules/lib/index.js",
                line: 2,
                column: 2,
                app: false,
            },
        ]);
    });

    it("scrubs errors before storing issues, events and culprit data", async () => {
        const { key } = await setUpProject();
        const secret = "ghp_" + "a".repeat(36);
        const response = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({
                type: "AuthError",
                message: `Login failed for bob@example.test with password=hunter2 and ${secret}`,
                stack: [
                    `AuthError: bob@example.test password=hunter2 ${secret}`,
                    "    at bob@example.test (src/auth.ts:10:2)",
                ].join("\n"),
            }),
        ]);
        const issue = await prisma.issue.findFirstOrThrow();
        const stored = await prisma.errorEvent.findFirstOrThrow();
        const serialized = JSON.stringify({ issue, stored });

        expect(response.status).toBe(202);
        expect(issue.message).toBe(
            "Login failed for [email] with password=[redacted] and [redacted]",
        );
        expect(issue.culprit).toBe("[email] (src/auth.ts)");
        expect(stored.message).toBe(issue.message);
        expect(serialized).not.toContain("bob@example.test");
        expect(serialized).not.toContain("hunter2");
        expect(serialized).not.toContain(secret);
        expect(serialized).not.toContain("password=hunter2");
    });

    it("keeps a stack unchanged when the message ends in token:", async () => {
        const { key } = await setUpProject();
        const stack = [
            "Error: Missing token:",
            "    at checkToken (src/auth.ts:10:2)",
            "    at handleLogin (src/login.ts:20:4)",
        ].join("\n");

        const response = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({
                type: "Error",
                message: "Missing token:",
                stack,
            }),
        ]);
        const issue = await prisma.issue.findFirstOrThrow();
        const stored = await prisma.errorEvent.findFirstOrThrow();

        expect(response.status).toBe(202);
        expect(issue.message).toBe("Missing token:");
        expect(issue.culprit).toBe("checkToken (src/auth.ts)");
        expect(stored.message).toBe("Missing token:");
        expect(stored.stack).toEqual([
            { function: "checkToken", file: "src/auth.ts", line: 10, column: 2, app: true },
            { function: "handleLogin", file: "src/login.ts", line: 20, column: 4, app: true },
        ]);
    });

    it("groups errors with different email addresses into one issue", async () => {
        const { key } = await setUpProject();

        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({
                id: randomUUID(),
                message: "User alice@example.test was not found",
                stack: "",
            }),
            errorEvent({
                id: randomUUID(),
                message: "User bob@example.test was not found",
                stack: "",
            }),
        ]);

        expect(await prisma.issue.count()).toBe(1);
        expect((await prisma.issue.findFirstOrThrow()).count).toBe(2);
    });

    it("accepts ingest payloads larger than the default JSON limit", async () => {
        const { key } = await setUpProject();
        const response = await request(app)
            .post("/api/ingest")
            .set("Authorization", `Bearer ${key}`)
            .send({
                version: EVENT_CONTRACT_VERSION,
                events: [event()],
                padding: "x".repeat(110_000),
            });

        expect(response.status).toBe(202);
    });

    it("keeps the default JSON limit on authentication routes", async () => {
        const response = await request(app)
            .post("/api/auth/login")
            .send({ padding: "x".repeat(110_000) });

        expect(response.status).toBe(413);
    });

    it.each(["/api/ingest", "/api/auth/login"])("refuses a compressed body on %s", async (path) => {
        const response = await request(app)
            .post(path)
            .set("Content-Type", "application/json")
            .set("Content-Encoding", "gzip")
            .serialize((body: string) => body)
            .send(gzipSync("{}"));

        expect(response.status).toBe(415);
    });

    it("stores request events and errors from the same batch", async () => {
        const { key } = await setUpProject();

        const response = await send(key, [event()], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent(),
        ]);

        expect(response.status).toBe(202);
        expect(response.body).toEqual({ received: 2, stored: 2 });
        expect(await prisma.event.count()).toBe(1);
        expect(await prisma.errorEvent.count()).toBe(1);
        expect(await prisma.issue.count()).toBe(1);
    });

    it("groups errors that share a fingerprint into one issue", async () => {
        const { key } = await setUpProject();
        const earlier = Date.now() - 5_000;
        const later = Date.now() - 1_000;

        const response = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ startedAt: later, message: "first" }),
            errorEvent({ startedAt: earlier, message: "second" }),
        ]);
        const issues = await prisma.issue.findMany();

        expect(response.body).toEqual({ received: 2, stored: 2 });
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ count: 2, message: "first" });
        expect(issues[0]?.firstSeenAt.getTime()).toBe(earlier);
        expect(issues[0]?.lastSeenAt.getTime()).toBe(later);
        expect(await prisma.errorEvent.count()).toBe(2);
    });

    it("keeps two broken routes apart when their handlers have no name", async () => {
        const { key } = await setUpProject();
        const stack = "TypeError: nope\n    at src/server.ts:10:4";

        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ route: "/cart/:id/total", stack }),
        ]);
        await prisma.issue.updateMany({ data: { alertDue: null } });
        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ route: "/cart/:id/total", stack }),
            errorEvent({ route: "/coupons/:code", stack }),
        ]);
        const issues = await prisma.issue.findMany({ orderBy: { count: "desc" } });

        expect(issues.map((issue) => [issue.count, issue.alertDue])).toEqual([
            [2, null],
            [1, "NEW_ISSUE"],
        ]);
    });

    it("groups the same fingerprint across batches", async () => {
        const { key } = await setUpProject();
        const earlier = Date.now() - 8_000;
        const later = Date.now() - 1_000;

        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [errorEvent({ startedAt: later })]);
        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ startedAt: earlier }),
        ]);
        const issue = await prisma.issue.findFirstOrThrow();

        expect(await prisma.issue.count()).toBe(1);
        expect(issue.count).toBe(2);
        expect(issue.firstSeenAt.getTime()).toBe(earlier);
        expect(issue.lastSeenAt.getTime()).toBe(later);
    });

    it("does not count a replayed error batch twice", async () => {
        const { key } = await setUpProject();
        const errors = [errorEvent(), errorEvent()];

        const first = await send(key, [], EVENT_CONTRACT_VERSION, undefined, errors);
        const second = await send(key, [], EVENT_CONTRACT_VERSION, undefined, errors);
        const issue = await prisma.issue.findFirstOrThrow();

        expect(first.body).toEqual({ received: 2, stored: 2 });
        expect(second.status).toBe(202);
        expect(second.body).toEqual({ received: 2, stored: 0 });
        expect(issue.count).toBe(2);
        expect(await prisma.errorEvent.count()).toBe(2);
    });

    it("reopens a resolved issue when a newer occurrence arrives", async () => {
        const { key } = await setUpProject();
        const firstAt = Date.now() - 20_000;

        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ startedAt: firstAt }),
        ]);
        const created = await prisma.issue.findFirstOrThrow();
        const resolvedAt = new Date(firstAt + 5_000);
        await prisma.issue.update({
            where: { id: created.id },
            data: { status: "RESOLVED", resolvedAt },
        });

        const response = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ startedAt: Date.now() - 1_000 }),
        ]);
        const issue = await prisma.issue.findFirstOrThrow();

        expect(response.status).toBe(202);
        expect(issue.status).toBe("OPEN");
        expect(issue.count).toBe(2);
        expect(issue.resolvedAt?.getTime()).toBe(resolvedAt.getTime());
        expect(issue.regressedAt).not.toBeNull();
        expect(Math.abs((issue.regressedAt?.getTime() ?? 0) - Date.now())).toBeLessThan(5_000);
    });

    it("keeps a resolved issue resolved when the occurrence is older", async () => {
        const { key } = await setUpProject();
        const resolvedAt = new Date(Date.now() - 5_000);
        const before = resolvedAt.getTime() - 10_000;

        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ startedAt: before - 10_000 }),
        ]);
        const created = await prisma.issue.findFirstOrThrow();
        await prisma.issue.update({
            where: { id: created.id },
            data: { status: "RESOLVED", resolvedAt },
        });

        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [errorEvent({ startedAt: before })]);
        const issue = await prisma.issue.findFirstOrThrow();

        expect(issue.status).toBe("RESOLVED");
        expect(issue.regressedAt).toBeNull();
        expect(issue.count).toBe(2);
        expect(issue.resolvedAt?.getTime()).toBe(resolvedAt.getTime());
    });

    it("corrects an error clock that is hours off using sentAt", async () => {
        const { key } = await setUpProject();
        const skew = 2 * 60 * 60 * 1000;
        const sentAt = Date.now() + skew;

        await send(key, [], EVENT_CONTRACT_VERSION, sentAt, [
            errorEvent({ startedAt: sentAt - 4_000 }),
        ]);
        const stored = await prisma.errorEvent.findFirstOrThrow();

        expect(Math.abs(stored.startedAt.getTime() - (Date.now() - 4_000))).toBeLessThan(1_000);
    });

    it("counts errors toward the daily quota", async () => {
        const { key, organizationId } = await setUpProject();
        await prisma.organization.update({
            where: { id: organizationId },
            data: { dailyEventLimit: 2 },
        });

        const accepted = await send(key, [event()], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent(),
        ]);
        const refused = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [errorEvent()]);
        const usage = await prisma.orgDailyUsage.findFirstOrThrow();

        expect(accepted.status).toBe(202);
        expect(accepted.body).toEqual({ received: 2, stored: 2 });
        expect(refused.status).toBe(429);
        expect(refused.body).toEqual({ error: "Daily event quota reached" });
        expect(await prisma.event.count()).toBe(1);
        expect(await prisma.errorEvent.count()).toBe(1);
        expect(usage.events).toBe(2);
    });

    it("counts errors toward the rate limit", async () => {
        const { key } = await setUpProject();
        const batch = () =>
            send(
                key,
                [],
                EVENT_CONTRACT_VERSION,
                undefined,
                Array.from({ length: 100 }, () => errorEvent()),
            );

        await batch();
        await batch();
        const response = await batch();

        expect(response.status).toBe(429);
        expect(response.headers["retry-after"]).toBe("1");
        expect(await prisma.errorEvent.count()).toBe(200);
    });

    it("rejects invalid error fields", async () => {
        const { key } = await setUpProject();

        const badId = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ id: "nope" }),
        ]);
        const longMessage = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ message: "x".repeat(2001) }),
        ]);
        const longStack = await send(key, [], EVENT_CONTRACT_VERSION, undefined, [
            errorEvent({ stack: "x".repeat(32_001) }),
        ]);
        const tooMany = await send(
            key,
            [],
            EVENT_CONTRACT_VERSION,
            undefined,
            Array.from({ length: 101 }, () => errorEvent()),
        );

        expect(badId.status).toBe(400);
        expect(longMessage.status).toBe(400);
        expect(longStack.status).toBe(400);
        expect(tooMany.status).toBe(400);
        expect(await prisma.errorEvent.count()).toBe(0);
        expect(await prisma.issue.count()).toBe(0);
    });

    it("deletes issues and error events with the project", async () => {
        const { key, projectId } = await setUpProject();
        await send(key, [], EVENT_CONTRACT_VERSION, undefined, [errorEvent()]);

        await prisma.project.delete({ where: { id: projectId } });

        expect(await prisma.issue.count()).toBe(0);
        expect(await prisma.errorEvent.count()).toBe(0);
    });
});
