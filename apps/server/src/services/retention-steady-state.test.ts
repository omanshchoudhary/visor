import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "../db.ts";
import { createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";
import { pruneOldData, type RetentionOptions } from "./retention.ts";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const START = new Date("2026-11-01T00:00:00.000Z");
const DAYS = 30;
const PER_DAY = { events: 50, minutes: 10, hours: 4, days: 1 };
const options: RetentionOptions = { eventsDays: 7, minutesDays: 7, hoursDays: 10, daysDays: 20 };

type Counts = { events: number; minutes: number; hours: number; days: number };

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

describe("retention under constant traffic", () => {
    let projectId: string;

    beforeEach(async () => {
        await resetDatabase();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "checkout-api");
    });

    async function storeDay(dayStart: number): Promise<void> {
        await prisma.event.createMany({
            data: Array.from({ length: PER_DAY.events }, (_, index) => ({
                id: randomUUID(),
                projectId,
                route: "/users/:id",
                method: "GET",
                statusCode: 200,
                durationUs: 1000,
                startedAt: new Date(dayStart + index * (DAY_MS / PER_DAY.events)),
            })),
        });
        await prisma.routeMinute.createMany({
            data: Array.from({ length: PER_DAY.minutes }, (_, index) => ({
                projectId,
                minute: new Date(dayStart + index * 90 * MINUTE_MS),
                ...metrics,
            })),
        });
        await prisma.routeHour.createMany({
            data: Array.from({ length: PER_DAY.hours }, (_, index) => ({
                projectId,
                hour: new Date(dayStart + index * 6 * HOUR_MS),
                ...metrics,
            })),
        });
        await prisma.routeDay.create({ data: { projectId, day: new Date(dayStart), ...metrics } });
    }

    async function counts(): Promise<Counts> {
        return {
            events: await prisma.event.count(),
            minutes: await prisma.routeMinute.count(),
            hours: await prisma.routeHour.count(),
            days: await prisma.routeDay.count(),
        };
    }

    it("stops growing once each window is full", async () => {
        const history: Counts[] = [];

        for (let day = 0; day < DAYS; day += 1) {
            const dayStart = START.getTime() + day * DAY_MS;
            await storeDay(dayStart);
            await pruneOldData(options, new Date(dayStart + 23 * HOUR_MS));
            history.push(await counts());
        }

        const windows: [keyof Counts, number][] = [
            ["events", options.eventsDays],
            ["minutes", options.minutesDays],
            ["hours", options.hoursDays],
            ["days", options.daysDays],
        ];

        for (const [table, window] of windows) {
            // today plus the full window behind it
            const steady = (window + 1) * PER_DAY[table];
            const series = history.map((day) => day[table]);

            expect(Math.max(...series)).toBeLessThanOrEqual(steady);
            for (let day = 1; day <= window; day += 1) {
                expect(series[day]).toBeGreaterThan(series[day - 1] ?? 0);
            }
            expect(series.slice(window)).toEqual(Array(DAYS - window).fill(steady));
        }
    });
});
