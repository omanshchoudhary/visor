import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { BAND_COUNT, floorToMinute } from "../services/rollup.ts";
import {
    addMember,
    createApiKey,
    createOrganization,
    createProject,
    signUp,
    type Account,
} from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

const MINUTE_MS = 60_000;

type Report = {
    version: string;
    before: { requests: number; errorRate: number } | null;
    after: { requests: number; errorRate: number } | null;
    verdict: string;
    problems: string[];
    comparedUntil: string | null;
};

describe("deploys", () => {
    let owner: Account;
    let organizationId: string;
    let projectId: string;
    let base: string;
    let key: string;

    beforeEach(async () => {
        await resetDatabase();
        owner = await signUp("owner@example.com");
        organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "api");
        base = `/api/orgs/${organizationId}/projects/${projectId}`;
        key = (await createApiKey(owner, organizationId, projectId)).key;
    });

    const report = (body: object, token = key) =>
        request(app).post("/api/deploys").set("Authorization", `Bearer ${token}`).send(body);
    const get = (path: string, account = owner) =>
        request(app).get(`${base}${path}`).set("Authorization", `Bearer ${account.token}`);
    const minutesAgo = (minutes: number) =>
        new Date(floorToMinute(new Date()).getTime() - minutes * MINUTE_MS);
    const deploy = (version: string, ago: number) =>
        prisma.deploy.create({ data: { projectId, version, deployedAt: minutesAgo(ago) } });

    async function traffic(ago: number, requests: number, failed: number): Promise<void> {
        const latency = new Array<number>(BAND_COUNT).fill(0);
        latency[3] = requests;
        await prisma.routeMinute.create({
            data: {
                projectId,
                route: "/pay",
                method: "POST",
                minute: minutesAgo(ago),
                requests,
                clientErrors: 0,
                serverErrors: failed,
                durationSumUs: BigInt(requests * 8000),
                durationMaxUs: 8000,
                latency,
            },
        });
    }

    it("records a deploy with an ingest key", async () => {
        const url = "https://github.com/acme/api/commit/a1f9c2e";
        const answer = await report({ version: "a1f9c2e", url });

        expect(answer.status).toBe(201);
        expect(answer.body).toMatchObject({ version: "a1f9c2e", url });
        expect(await prisma.deploy.count({ where: { projectId } })).toBe(1);
    });

    it("counts a restart of the same version once, and a rollback again", async () => {
        expect((await report({ version: "a" })).status).toBe(201);
        expect((await report({ version: "a" })).status).toBe(200);
        expect((await report({ version: "b" })).status).toBe(201);
        expect((await report({ version: "a" })).status).toBe(201);

        expect(await prisma.deploy.count()).toBe(3);
    });

    it("counts one deploy when many instances start at the same moment", async () => {
        await Promise.all(
            Array.from({ length: 10 }, () => prisma.$queryRaw`SELECT 1 FROM pg_sleep(0.05)`),
        );
        const answers = await Promise.all(
            Array.from({ length: 8 }, () => report({ version: "a" })),
        );

        expect(answers.filter((answer) => answer.status === 201)).toHaveLength(1);
        expect(await prisma.deploy.count()).toBe(1);
    });

    it("refuses other keys and bad input", async () => {
        const read = await createApiKey(owner, organizationId, projectId, "READ");
        expect((await report({ version: "a" }, read.key)).status).toBe(401);
        expect((await report({ version: "a" }, "nope")).status).toBe(401);
        expect((await request(app).post("/api/deploys").send({ version: "a" })).status).toBe(401);

        for (const body of [
            {},
            { version: "" },
            { version: "x".repeat(101) },
            { version: "a\0b" },
            { version: "a", url: "javascript:alert(1)" },
            { version: "a", url: "not a link" },
        ]) {
            expect((await report(body)).status, JSON.stringify(body)).toBe(400);
        }
        expect((await report({ version: "a", url: "https://a.com/\0" })).status).toBeLessThan(500);
    });

    it("limits how often one key can report", async () => {
        const answers = [];
        for (let index = 0; index < 31; index += 1) {
            answers.push((await report({ version: `v${index}` })).status);
        }

        expect(answers.filter((status) => status === 201)).toHaveLength(30);
        expect(answers.at(-1)).toBe(429);
    });

    it("flags a deploy that made errors jump, and not the one before it", async () => {
        await deploy("good", 100);
        await deploy("bad", 50);
        await traffic(120, 200, 1);
        await traffic(80, 200, 1);
        await traffic(60, 200, 1);
        await traffic(40, 200, 60);

        const list = (await get("/deploys")).body as Report[];

        expect(list.map((item) => [item.version, item.verdict, item.problems])).toEqual([
            ["bad", "WORSE", ["ERRORS"]],
            ["good", "FINE", []],
        ]);
        expect(list[0]?.before).toMatchObject({ requests: 400, errorRate: 0.005 });
        expect(list[0]?.after).toMatchObject({ requests: 200, errorRate: 0.3 });
        expect(list[0]?.comparedUntil).toBeNull();
    });

    it("leaves out the minutes where both versions answer", async () => {
        await deploy("a", 50);
        await traffic(60, 100, 0);
        await traffic(50, 100, 100);
        await traffic(49, 100, 100);
        await traffic(40, 100, 0);

        const [item] = (await get("/deploys")).body as Report[];
        expect(item).toMatchObject({ verdict: "FINE", after: { requests: 100, errorRate: 0 } });
    });

    it("never mixes in another project's traffic", async () => {
        const other = await createProject(owner, organizationId, "other");
        await deploy("a", 50);
        await traffic(60, 100, 0);
        await traffic(40, 100, 0);
        await prisma.routeMinute.updateMany({ data: { projectId: other } });
        await traffic(60, 30, 0);

        const [item] = (await get("/deploys")).body as Report[];
        expect(item).toMatchObject({ before: { requests: 30 }, after: null, verdict: "UNKNOWN" });
    });

    it("says it is still comparing right after a deploy", async () => {
        await report({ version: "a" });

        const [item] = (await get("/deploys")).body as Report[];
        expect(item).toMatchObject({ verdict: "UNKNOWN", before: null, after: null });
        expect(new Date(item?.comparedUntil ?? 0).getTime()).toBeGreaterThan(Date.now());
    });

    it("lists the deploys inside a chart's range", async () => {
        await deploy("old", 90);
        await deploy("new", 10);

        const versions = async (range: string) =>
            ((await get(`/deploys/marks?range=${range}`)).body as { version: string }[]).map(
                (mark) => mark.version,
            );
        expect(await versions("1h")).toEqual(["new"]);
        expect(await versions("24h")).toEqual(["new", "old"]);
        expect((await get("/deploys/marks?range=9y")).status).toBe(400);
    });

    it("says which version a bug was first seen in", async () => {
        const issue = (fingerprint: string, ago: number) =>
            prisma.issue.create({
                data: {
                    projectId,
                    fingerprint,
                    type: "Error",
                    message: "boom",
                    culprit: "pay",
                    firstSeenAt: minutesAgo(ago),
                    lastSeenAt: new Date(),
                },
            });
        const [before, during, after, reportedLate] = [
            await issue("1", 90),
            await issue("2", 30),
            await issue("3", 5),
            await issue("4", 21),
        ];
        await deploy("a", 60);
        await deploy("b", 20);
        const firstDeploy = async (id: string) =>
            ((await get(`/issues/${id}`)).body as { firstDeploy: { version: string } | null })
                .firstDeploy?.version;

        expect(await firstDeploy(before.id)).toBeUndefined();
        expect(await firstDeploy(during.id)).toBe("a");
        expect(await firstDeploy(after.id)).toBe("b");
        expect(await firstDeploy(reportedLate.id)).toBe("b");
    });

    it("shows deploys to viewers and hides them from everyone else", async () => {
        const viewer = await signUp("viewer@example.com");
        const stranger = await signUp("stranger@example.com");
        await addMember(viewer, organizationId, "VIEWER");

        for (const path of ["/deploys", "/deploys/marks"]) {
            expect((await get(path, viewer)).status).toBe(200);
            expect((await get(path, stranger)).status).toBe(404);
            expect((await request(app).get(`${base}${path}`)).status).toBe(401);
        }
    });
});
