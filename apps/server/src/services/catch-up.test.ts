import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "../db.ts";
import { createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";
import { catchUp, createCatchUp } from "./catch-up.ts";
import { createRetentionJob } from "./retention.ts";
import * as rollup from "./rollup.ts";

vi.mock("./rollup.ts", { spy: true });

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const now = new Date("2026-12-06T15:30:20.000Z");
const today = new Date("2026-12-06T00:00:00.000Z");
const retention = {
    intervalMs: HOUR_MS,
    eventsDays: 7,
    minutesDays: 7,
    hoursDays: 90,
    daysDays: 365,
};

function ago(ms: number): Date {
    return new Date(now.getTime() - ms);
}

describe("catchUp", () => {
    let projectId: string;

    beforeEach(async () => {
        await resetDatabase();
        vi.clearAllMocks();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "checkout-api");
    });

    async function store(at: Date, count = 1, route = "/checkout"): Promise<void> {
        await prisma.event.createMany({
            data: Array.from({ length: count }, () => ({
                id: randomUUID(),
                projectId,
                route,
                method: "POST",
                statusCode: 200,
                durationUs: 1000,
                startedAt: at,
            })),
        });
    }

    async function requests() {
        const query = { _sum: { requests: true } } as const;
        const [minutes, hours, days] = await Promise.all([
            prisma.routeMinute.aggregate(query),
            prisma.routeHour.aggregate(query),
            prisma.routeDay.aggregate(query),
        ]);

        return {
            minutes: minutes._sum.requests ?? 0,
            hours: hours._sum.requests ?? 0,
            days: days._sum.requests ?? 0,
        };
    }

    function rows() {
        return Promise.all([
            prisma.routeMinute.findMany({ orderBy: { minute: "asc" } }),
            prisma.routeHour.findMany({ orderBy: { hour: "asc" } }),
            prisma.routeDay.findMany({ orderBy: { day: "asc" } }),
        ]);
    }

    it("rolls what the server left behind days ago, at every level", async () => {
        await store(ago(5 * DAY_MS), 3);
        await store(ago(2 * DAY_MS + 3 * HOUR_MS), 4);
        await store(ago(20 * MINUTE_MS), 5);

        await catchUp(now);

        expect(await requests()).toEqual({ minutes: 12, hours: 7, days: 7 });
    });

    it("leaves the open minute alone", async () => {
        await store(ago(10_000), 2);

        await catchUp(now);

        expect((await requests()).minutes).toBe(0);
    });

    it("finishes buckets that were rolled before their last events came in", async () => {
        const last = ago(DAY_MS);
        await store(last, 2);
        await store(new Date(last.getTime() - 10 * MINUTE_MS), 5);
        await rollup.rollupMinute(last);
        await rollup.rollupHour(last);
        await rollup.rollupDay(last);
        await store(last, 1);

        await catchUp(now);

        expect(await requests()).toEqual({ minutes: 8, hours: 8, days: 8 });
    });

    it("rolls only buckets that have something to roll", async () => {
        await store(ago(6 * DAY_MS), 2);
        await store(ago(DAY_MS), 2);
        await rollup.rollupMinute(ago(DAY_MS));
        vi.clearAllMocks();

        await catchUp(now);

        expect(rollup.rollupMinute).toHaveBeenCalledTimes(1);
        expect(rollup.rollupHour).toHaveBeenCalledTimes(2);
        expect(rollup.rollupDay).toHaveBeenCalledTimes(2);
    });

    it("changes nothing when it runs again", async () => {
        await store(ago(3 * DAY_MS), 3);
        await catchUp(now);
        const before = await rows();
        vi.clearAllMocks();

        await catchUp(now);

        expect(await rows()).toEqual(before);
        expect(rollup.rollupMinute).not.toHaveBeenCalled();
        expect(rollup.rollupHour).not.toHaveBeenCalled();
        expect(rollup.rollupDay).not.toHaveBeenCalled();
    });

    it("keeps hours and days whose source rows are already gone", async () => {
        const old = ago(5 * DAY_MS);
        await store(old, 3);
        await store(new Date(old.getTime() - HOUR_MS), 4);
        await catchUp(now);
        await prisma.routeMinute.deleteMany();
        await prisma.event.deleteMany({ where: { startedAt: old } });

        await catchUp(now);
        await rollup.rollupHour(old);
        expect(await requests()).toMatchObject({ hours: 7, days: 7 });

        await prisma.routeHour.deleteMany({ where: { hour: rollup.floorToHour(old) } });
        await rollup.rollupDay(old);
        expect(await requests()).toMatchObject({ days: 7 });
    });

    it("doesn't roll minutes again that are only kept shorter than raw events", async () => {
        await store(ago(4 * DAY_MS), 3);
        await catchUp(now);
        await prisma.routeMinute.deleteMany();
        vi.clearAllMocks();

        await catchUp(now);

        expect(rollup.rollupMinute).not.toHaveBeenCalled();
    });

    describe("before retention", () => {
        const tooLongForTheIndex = randomBytes(6000).toString("hex");

        it("rolls old rows before they are deleted", async () => {
            await store(ago(20 * DAY_MS), 6);
            const job = createRetentionJob({ ...retention, beforePrune: createCatchUp() });

            await job.tick(now);

            expect(await prisma.event.count()).toBe(0);
            expect(await requests()).toEqual({ minutes: 0, hours: 6, days: 6 });
        });

        it("rolls the others when one bucket can't be rolled, and keeps its day", async () => {
            await store(ago(20 * DAY_MS), 1, tooLongForTheIndex);
            await store(ago(20 * DAY_MS + HOUR_MS), 2);
            await store(ago(18 * DAY_MS), 3);
            const job = createRetentionJob({ ...retention, beforePrune: createCatchUp() });

            await job.tick(now);
            await job.tick(now);

            expect(await requests()).toMatchObject({ hours: 5, days: 5 });
            expect(await prisma.event.count()).toBe(3);

            await prisma.event.updateMany({
                where: { route: tooLongForTheIndex },
                data: { route: "/short" },
            });
            await job.tick(now);

            expect(await requests()).toEqual({ minutes: 0, hours: 6, days: 6 });
            expect(await prisma.event.count()).toBe(0);
        });

        it("deletes nothing when it can't tell what is left to roll", async () => {
            await store(ago(20 * DAY_MS), 6);
            const job = createRetentionJob({
                ...retention,
                beforePrune: () => Promise.reject(new Error("database is down")),
            });

            await expect(job.tick(now)).rejects.toThrow("database is down");

            expect(await prisma.event.count()).toBe(6);
        });
    });

    it("heals a gap while the server keeps running", async () => {
        const run = createCatchUp();
        await run(new Date(today.getTime() + HOUR_MS));
        const cut = new Date(today.getTime() + 2 * HOUR_MS);
        await store(cut, 2);
        await rollup.rollupMinute(cut);
        await rollup.rollupHour(cut);
        await store(cut, 3);

        await run(now);

        expect(await requests()).toEqual({ minutes: 5, hours: 5, days: 0 });

        await run(new Date(now.getTime() + DAY_MS));

        expect(await requests()).toEqual({ minutes: 5, hours: 5, days: 5 });
    });

    it("catches up on a week of quiet with a few busy minutes in no time", async () => {
        for (let day = 1; day <= 6; day += 1) await store(ago(day * DAY_MS), 50);
        const started = performance.now();

        await catchUp(now);

        expect(performance.now() - started).toBeLessThan(1000);
        expect(await requests()).toEqual({ minutes: 300, hours: 300, days: 300 });
    });
});
