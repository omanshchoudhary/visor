import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { EVENT_CONTRACT_VERSION, type RequestEvent } from "@visorhq/contract";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { createApiKey, createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";
import { catchUp } from "./catch-up.ts";
import { floorToHour, floorToMinute } from "./rollup.ts";
import { createScheduler } from "./scheduler.ts";

const MINUTE_MS = 60_000;

function event(startedAt: number): RequestEvent {
    return {
        id: randomUUID(),
        route: "/checkout",
        method: "POST",
        statusCode: 500,
        durationUs: 40_000,
        startedAt,
    };
}

describe("late events", () => {
    let key: string;

    beforeEach(async () => {
        await resetDatabase();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const projectId = await createProject(owner, organizationId, "checkout-api");
        key = (await createApiKey(owner, organizationId, projectId)).key;
    });

    function send(events: RequestEvent[]) {
        return request(app)
            .post("/api/ingest")
            .set("Authorization", `Bearer ${key}`)
            .send({ version: EVENT_CONTRACT_VERSION, sentAt: Date.now(), events });
    }

    const scheduler = () => createScheduler({ intervalMs: 60_000, lagMinutes: 3 });

    it("rolls a minute whose events arrive after its window has passed", async () => {
        const startedAt = Date.now() - 20 * MINUTE_MS;
        const minute = floorToMinute(new Date(startedAt));

        // the window already closed on this minute, with nothing in it
        await scheduler().tick();
        expect(await prisma.routeMinute.count({ where: { minute } })).toBe(0);

        expect((await send([event(startedAt), event(startedAt + 1)])).status).toBe(202);
        expect(await prisma.lateMinute.count()).toBe(1);

        await scheduler().tick();

        const row = await prisma.routeMinute.findFirstOrThrow({ where: { minute } });
        expect(row).toMatchObject({ requests: 2, serverErrors: 2 });
        expect(await prisma.lateMinute.count()).toBe(0);
    });

    it("rolls the closed hour a late minute belongs to", async () => {
        const thisHour = floorToHour(new Date()).getTime();
        const startedAt = Math.min(
            Math.max(thisHour - 30 * MINUTE_MS, Date.now() - 55 * MINUTE_MS),
            thisHour - 1,
        );
        const hour = floorToHour(new Date(startedAt));

        await send([event(startedAt)]);
        await scheduler().tick();

        expect(await prisma.routeHour.findFirstOrThrow({ where: { hour } })).toMatchObject({
            requests: 1,
        });
    });

    it("rolls the other minutes when one can't be rolled", async () => {
        const project = await prisma.project.findFirstOrThrow();
        const store = (minutesAgo: number, route: string) =>
            prisma.event.create({
                data: {
                    ...event(Date.now()),
                    projectId: project.id,
                    route,
                    startedAt: new Date(Date.now() - minutesAgo * MINUTE_MS),
                },
            });
        const tooLongForTheIndex = randomBytes(6000).toString("hex");
        const lateAgo = [30, 20];

        await store(3, tooLongForTheIndex);
        await store(2, "/window");
        await store(30, tooLongForTheIndex);
        await store(20, "/late");
        await prisma.lateMinute.createMany({
            data: lateAgo.map((ago) => ({
                minute: floorToMinute(new Date(Date.now() - ago * MINUTE_MS)),
            })),
        });

        await expect(scheduler().tick()).rejects.toThrow();

        const rolled = await prisma.routeMinute.findMany({ orderBy: { route: "asc" } });
        expect(rolled.map((row) => row.route)).toEqual(["/late", "/window"]);
        expect(await prisma.lateMinute.count()).toBe(1);
    });

    it("leaves recent events to the regular window", async () => {
        expect((await send([event(Date.now())])).status).toBe(202);

        expect(await prisma.lateMinute.count()).toBe(0);
    });

    it("rolls on-time minutes the window passed while the server was down", async () => {
        const startedAt = Date.now() - 20 * MINUTE_MS;
        const minute = floorToMinute(new Date(startedAt));

        expect((await send([event(startedAt)])).status).toBe(202);
        await prisma.lateMinute.deleteMany();

        await scheduler().tick();
        expect(await prisma.routeMinute.count({ where: { minute } })).toBe(0);

        await catchUp(new Date());

        expect(await prisma.routeMinute.findFirstOrThrow({ where: { minute } })).toMatchObject({
            requests: 1,
        });
    });
});
