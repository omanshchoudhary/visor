import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { prisma } from "../db.ts";
import { createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";
import {
    LATENCY_BANDS,
    bandFor,
    mergeLatency,
    percentile,
    rollupDay,
    rollupHour,
    rollupMinute,
} from "./rollup.ts";

const HOUR = new Date("2026-11-02T14:00:00.000Z");
const MINUTE_MS = 60_000;
const QUANTILES = [0.5, 0.95, 0.99] as const;

type Raw = { durationUs: number; statusCode: number; startedAt: Date };

// seeded, so a failure reproduces exactly
function random(seed: number): () => number {
    let state = seed;

    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

// the true nearest-rank percentile, straight from the raw durations
function exactPercentile(durations: number[], quantile: number): number {
    const sorted = [...durations].sort((a, b) => a - b);
    const rank = Math.max(1, Math.ceil(quantile * sorted.length));

    return sorted[rank - 1] ?? 0;
}

function histogramOf(durations: number[]): number[] {
    const histogram = mergeLatency([]);

    for (const duration of durations) {
        histogram[bandFor(duration)] = (histogram[bandFor(duration)] ?? 0) + 1;
    }

    return histogram;
}

describe("rollup accuracy against raw events", () => {
    let projectId: string;

    beforeEach(async () => {
        await resetDatabase();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "checkout-api");
    });

    async function store(raws: Raw[]): Promise<void> {
        await prisma.event.createMany({
            data: raws.map((raw) => ({
                id: randomUUID(),
                projectId,
                route: "/orders/:id",
                method: "GET",
                ...raw,
            })),
        });
    }

    async function rollWholeHour(): Promise<void> {
        for (let minute = 0; minute < 60; minute += 1) {
            await rollupMinute(new Date(HOUR.getTime() + minute * MINUTE_MS));
        }
        await rollupHour(HOUR);
        await rollupDay(HOUR);
    }

    it("matches raw counts, sums, max and percentiles at every level", async () => {
        const next = random(42);
        const raws: Raw[] = [];

        // a skewed spread like real traffic: mostly fast, a long slow tail, some errors
        for (let minute = 0; minute < 60; minute += 1) {
            const perMinute = Math.floor(next() * 80);

            for (let index = 0; index < perMinute; index += 1) {
                const roll = next();
                raws.push({
                    durationUs: Math.round(500 * Math.exp(next() * 9)),
                    statusCode: roll < 0.03 ? 500 : roll < 0.08 ? 404 : 200,
                    startedAt: new Date(HOUR.getTime() + minute * MINUTE_MS + next() * 59_000),
                });
            }
        }
        await store(raws);

        await rollWholeHour();

        const durations = raws.map((raw) => raw.durationUs);
        const minutes = await prisma.routeMinute.findMany();
        const hour = await prisma.routeHour.findFirstOrThrow();
        const day = await prisma.routeDay.findFirstOrThrow();

        for (const level of [hour, day]) {
            expect(level.requests).toBe(raws.length);
            expect(level.serverErrors).toBe(raws.filter((raw) => raw.statusCode >= 500).length);
            expect(level.clientErrors).toBe(
                raws.filter((raw) => raw.statusCode >= 400 && raw.statusCode < 500).length,
            );
            expect(level.durationSumUs).toBe(BigInt(durations.reduce((sum, d) => sum + d, 0)));
            expect(level.durationMaxUs).toBe(Math.max(...durations));
            // merging minutes into hours and days loses nothing
            expect(level.latency).toEqual(histogramOf(durations));
        }
        expect(mergeLatency(minutes.map((row) => row.latency))).toEqual(hour.latency);

        for (const quantile of QUANTILES) {
            const exact = exactPercentile(durations, quantile);
            const reported = percentile(hour.latency, quantile, hour.durationMaxUs);

            // stated tolerance: more than half the truth, less than twice it
            expect(bandFor(reported)).toBe(bandFor(exact));
            expect(reported).toBeGreaterThan(exact / 2);
            expect(reported).toBeLessThan(Math.max(2 * exact, LATENCY_BANDS[0]));
            expect(reported).toBeLessThanOrEqual(hour.durationMaxUs);
            expect(percentile(day.latency, quantile, day.durationMaxUs)).toBe(reported);
        }
    });

    it("leaves an empty minute empty and the hour unaffected by it", async () => {
        await store([
            { durationUs: 3000, statusCode: 200, startedAt: new Date(HOUR.getTime() + 5_000) },
            {
                durationUs: 3000,
                statusCode: 200,
                startedAt: new Date(HOUR.getTime() + 2 * MINUTE_MS + 5_000),
            },
        ]);

        await rollWholeHour();

        expect(
            await prisma.routeMinute.count({
                where: { minute: new Date(HOUR.getTime() + MINUTE_MS) },
            }),
        ).toBe(0);
        expect((await prisma.routeHour.findFirstOrThrow()).requests).toBe(2);
    });

    it("reports a single request as every percentile", async () => {
        await store([
            { durationUs: 12_500, statusCode: 200, startedAt: new Date(HOUR.getTime() + 1_000) },
        ]);

        await rollWholeHour();
        const hour = await prisma.routeHour.findFirstOrThrow();

        for (const quantile of QUANTILES) {
            expect(percentile(hour.latency, quantile, hour.durationMaxUs)).toBe(12_500);
        }
        expect(hour.durationMaxUs).toBe(12_500);
    });

    it("keeps one huge outlier out of p50 and p99 but in the max", async () => {
        const fast = Array.from({ length: 199 }, (_, index) => ({
            durationUs: 5_000,
            statusCode: 200,
            startedAt: new Date(HOUR.getTime() + index * 1_000),
        }));
        await store([
            ...fast,
            { durationUs: 20_000_000, statusCode: 200, startedAt: new Date(HOUR.getTime() + 500) },
        ]);

        await rollWholeHour();
        const hour = await prisma.routeHour.findFirstOrThrow();

        expect(percentile(hour.latency, 0.5, hour.durationMaxUs)).toBeLessThanOrEqual(8_000);
        expect(percentile(hour.latency, 0.99, hour.durationMaxUs)).toBeLessThanOrEqual(8_000);
        expect(hour.durationMaxUs).toBe(20_000_000);
        // the mean would say ~105ms and hide that 199 of 200 requests took 5ms
        expect(Number(hour.durationSumUs) / hour.requests).toBeGreaterThan(100_000);
    });

    it("reports a request slower than every band edge as it was", async () => {
        await store([
            {
                durationUs: 90_000_000,
                statusCode: 200,
                startedAt: new Date(HOUR.getTime() + 1_000),
            },
        ]);

        await rollWholeHour();
        const hour = await prisma.routeHour.findFirstOrThrow();

        expect(percentile(hour.latency, 0.99, hour.durationMaxUs)).toBe(90_000_000);
        expect(hour.durationMaxUs).toBe(90_000_000);
    });
});
