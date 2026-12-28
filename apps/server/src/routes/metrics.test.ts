import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { PLANS, RANGES, getSeries } from "../services/metrics.ts";
import { BAND_COUNT, bandFor, floorToHour, floorToMinute } from "../services/rollup.ts";
import { addMember, createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

type Account = Awaited<ReturnType<typeof signUp>>;

type Bucket = {
    route?: string;
    method?: string;
    requests: number;
    clientErrors?: number;
    serverErrors?: number;
    durationUs?: number; // every request in the bucket took this long
};

function metrics(bucket: Bucket) {
    const latency = new Array<number>(BAND_COUNT).fill(0);
    const durationUs = bucket.durationUs ?? 10_000;
    latency[bandFor(durationUs)] = bucket.requests;

    return {
        route: bucket.route ?? "/orders/:id",
        method: bucket.method ?? "GET",
        requests: bucket.requests,
        clientErrors: bucket.clientErrors ?? 0,
        serverErrors: bucket.serverErrors ?? 0,
        durationSumUs: BigInt(durationUs * bucket.requests),
        durationMaxUs: durationUs,
        latency,
    };
}

describe("metrics routes", () => {
    let owner: Account;
    let organizationId: string;
    let projectId: string;

    beforeEach(async () => {
        await resetDatabase();
        owner = await signUp("owner@example.com");
        organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "checkout-api");
    });

    function get(path: string, account: Account = owner) {
        return request(app)
            .get(`/api/orgs/${organizationId}/projects/${projectId}/metrics${path}`)
            .set("Authorization", `Bearer ${account.token}`);
    }

    async function minuteRow(minutesAgo: number, bucket: Bucket): Promise<void> {
        await prisma.routeMinute.create({
            data: {
                projectId,
                minute: floorToMinute(new Date(Date.now() - minutesAgo * MINUTE_MS)),
                ...metrics(bucket),
            },
        });
    }

    async function hourRow(hoursBeforeThisHour: number, bucket: Bucket): Promise<void> {
        await prisma.routeHour.create({
            data: {
                projectId,
                hour: new Date(floorToHour(new Date()).getTime() - hoursBeforeThisHour * HOUR_MS),
                ...metrics(bucket),
            },
        });
    }

    it("sums the last hour and compares it with the hour before", async () => {
        await minuteRow(5, { requests: 90, serverErrors: 9, durationUs: 10_000 });
        await minuteRow(20, { requests: 10, clientErrors: 4, durationUs: 300_000 });
        await minuteRow(90, { requests: 40, durationUs: 3_000 });

        const response = await get("/overview?range=1h");

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            requests: 100,
            errorRate: 0.09,
            p50: 12.444,
            p95: 278,
            p99: 295.6,
            previous: { requests: 40, errorRate: 0, p50: 2.5, p95: 2.95, p99: 3 },
        });
    });

    it("answers a point per minute for the last hour, zero where nothing happened", async () => {
        await minuteRow(10, { requests: 7, serverErrors: 2 });

        const response = await get("/series?range=1h");
        const points = response.body as { requests: number; errors: number }[];
        const busy = points.filter((point) => point.requests > 0);

        expect(points.length).toBeGreaterThanOrEqual(58);
        expect(points.length).toBeLessThanOrEqual(60);
        expect(busy).toHaveLength(1);
        expect(busy[0]).toMatchObject({ requests: 7, errors: 2, p50: 9.143, p95: 10 });
    });

    async function steadyTraffic(from: Date, now: Date): Promise<void> {
        const lastTick = floorToMinute(new Date(now.getTime() - MINUTE_MS)).getTime();
        const thisHour = floorToHour(now).getTime();
        const minutes = [];
        const hours = [];

        for (let at = from.getTime(); at < lastTick; at += MINUTE_MS) {
            if (at < now.getTime() - 26 * HOUR_MS) continue;
            minutes.push({ projectId, minute: new Date(at), ...metrics({ requests: 1 }) });
        }
        for (let at = from.getTime(); at < thisHour; at += HOUR_MS) {
            hours.push({ projectId, hour: new Date(at), ...metrics({ requests: 60 }) });
        }
        await prisma.routeMinute.createMany({ data: minutes });
        await prisma.routeHour.createMany({ data: hours });
    }

    it.each([
        "2026-12-06T14:07:20.000Z",
        "2026-12-06T14:00:00.000Z",
        "2026-12-06T14:00:40.000Z",
        "2026-12-06T16:01:10.000Z",
        "2026-12-07T00:01:59.999Z",
    ])("draws steady traffic as a flat line, edges included, at %s", async (time) => {
        const now = new Date(time);
        await steadyTraffic(new Date(floorToHour(now).getTime() - 32 * 24 * HOUR_MS), now);

        for (const range of RANGES) {
            const points = await getSeries(owner.userId, organizationId, projectId, range, now);
            const { bucketMs, lengthMs } = PLANS[range];
            const first = new Date(points[0]?.t ?? 0).getTime();
            const end = new Date(points.at(-1)?.t ?? 0).getTime() + bucketMs;

            expect(new Set(points.map((point) => point.requests))).toEqual(
                new Set([bucketMs / MINUTE_MS]),
            );
            expect(first).toBeLessThanOrEqual(now.getTime() - lengthMs);
            expect(end).toBeGreaterThan(now.getTime() - bucketMs - 3 * MINUTE_MS);
        }
    });

    it("keeps quiet buckets at zero up to the last closed one", async () => {
        const now = new Date("2026-12-06T14:07:20.000Z");
        await prisma.routeMinute.create({
            data: {
                projectId,
                minute: new Date("2026-12-06T13:20:00.000Z"),
                ...metrics({ requests: 3 }),
            },
        });

        const hour = await getSeries(owner.userId, organizationId, projectId, "1h", now);
        const day = await getSeries(owner.userId, organizationId, projectId, "24h", now);

        expect(hour.at(-1)).toMatchObject({ t: "2026-12-06T14:05:00.000Z", requests: 0 });
        expect(day.at(-1)).toMatchObject({ t: "2026-12-06T13:45:00.000Z", requests: 0 });
        expect(hour.reduce((sum, point) => sum + point.requests, 0)).toBe(3);
        expect(day.reduce((sum, point) => sum + point.requests, 0)).toBe(3);
    });

    it("shows a new project its first requests as soon as they are rolled", async () => {
        const now = new Date("2026-12-06T14:07:20.000Z");
        await prisma.routeMinute.create({
            data: {
                projectId,
                minute: new Date("2026-12-06T14:06:00.000Z"),
                ...metrics({ requests: 3 }),
            },
        });

        for (const range of RANGES) {
            const points = await getSeries(owner.userId, organizationId, projectId, range, now);

            expect(points.filter((point) => point.requests > 0)).toHaveLength(1);
            expect(points.at(-1)?.requests).toBe(3);
        }
    });

    it("doesn't round a steady 804 ms route up to a second", async () => {
        await minuteRow(5, { route: "/reports", requests: 5, durationUs: 804_000 });

        const [reports] = (await get("/routes?range=1h")).body as { p95: number; p99: number }[];

        expect(reports).toMatchObject({ p95: 804, p99: 804 });
    });

    it("caps a 7 day percentile at the slowest request across hours and minutes", async () => {
        await hourRow(3, { requests: 10, durationUs: 600_000 });
        await minuteRow(1, { requests: 10, durationUs: 900_000 });

        const overview = (await get("/overview?range=7d")).body as { p99: number };

        expect(overview.p99).toBe(900);
    });

    it("reads closed hours from hour rows and the latest stretch from minutes, never both", async () => {
        await hourRow(3, { requests: 1000 });
        // already inside that hour row, so it must not be counted again
        await prisma.routeMinute.create({
            data: {
                projectId,
                minute: new Date(floorToHour(new Date()).getTime() - 3 * HOUR_MS + 5 * MINUTE_MS),
                ...metrics({ requests: 50 }),
            },
        });
        await minuteRow(1, { requests: 25 });

        const response = await get("/overview?range=7d");

        expect((response.body as { requests: number }).requests).toBe(1025);
    });

    it("lists routes busiest first with their own numbers", async () => {
        await minuteRow(5, { route: "/health", requests: 5 });
        await minuteRow(5, { route: "/checkout", method: "POST", requests: 50, serverErrors: 5 });
        await minuteRow(6, { route: "/checkout", method: "POST", requests: 50 });

        const response = await get("/routes?range=1h");

        expect(response.body).toEqual([
            {
                method: "POST",
                route: "/checkout",
                requests: 100,
                errorRate: 0.05,
                p50: 9,
                p95: 9.9,
                p99: 9.98,
            },
            {
                method: "GET",
                route: "/health",
                requests: 5,
                errorRate: 0,
                p50: 9.2,
                p95: 10,
                p99: 10,
            },
        ]);
    });

    it("details one route with its statuses and latency bands", async () => {
        await minuteRow(5, {
            route: "/checkout",
            method: "POST",
            requests: 100,
            clientErrors: 10,
            serverErrors: 5,
            durationUs: 40_000,
        });
        await minuteRow(5, { route: "/health", requests: 999 });

        const response = await get(
            `/route?range=1h&method=POST&route=${encodeURIComponent("/checkout")}`,
        );
        const body = response.body as {
            requests: number;
            statuses: unknown;
            latencyBuckets: { upToMs: number | null; count: number }[];
        };

        expect(response.status).toBe(200);
        expect(body.requests).toBe(100);
        expect(body.statuses).toEqual([
            { status: "success", count: 85 },
            { status: "4xx", count: 10 },
            { status: "5xx", count: 5 },
        ]);
        expect(body.latencyBuckets).toHaveLength(BAND_COUNT);
        expect(body.latencyBuckets.find((bucket) => bucket.count > 0)).toEqual({
            upToMs: 64,
            count: 100,
        });
        expect(body.latencyBuckets.at(-1)?.upToMs).toBeNull();
    });

    it("answers zeros, not errors, for a project with no traffic", async () => {
        const response = await get("/overview?range=30d");

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ requests: 0, errorRate: 0, p50: 0, p95: 0 });
    });

    it("rejects an unknown range", async () => {
        expect((await get("/overview?range=2y")).status).toBe(400);
    });

    it("lets a viewer read and hides the project from strangers", async () => {
        const viewer = await signUp("viewer@example.com");
        const stranger = await signUp("stranger@example.com");
        await addMember(viewer, organizationId, "VIEWER");

        expect((await get("/overview", viewer)).status).toBe(200);
        expect((await get("/overview", stranger)).status).toBe(404);
    });

    it("answers the 30 day views fast with 30 days of rollups across 50 routes", async () => {
        const thisHour = floorToHour(new Date()).getTime();
        const rows = [];

        for (let hour = 1; hour <= 30 * 24; hour += 1) {
            for (let route = 0; route < 50; route += 1) {
                rows.push({
                    projectId,
                    hour: new Date(thisHour - hour * HOUR_MS),
                    ...metrics({ route: `/route-${route}`, requests: 20, serverErrors: 1 }),
                });
            }
        }
        await prisma.routeHour.createMany({ data: rows });
        await prisma.$executeRaw`ANALYZE "RouteHour"`;
        await get("/overview?range=30d");

        for (const path of ["/overview?range=30d", "/series?range=30d", "/routes?range=30d"]) {
            const started = performance.now();
            const response = await get(path);
            const elapsed = performance.now() - started;

            expect(response.status).toBe(200);
            expect(elapsed).toBeLessThan(300);
        }
    }, 60_000);
});
