import { randomUUID } from "node:crypto";

import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { readRateLimiter } from "../services/rate-limit.ts";
import { BAND_COUNT, bandFor, floorToMinute } from "../services/rollup.ts";
import {
    createApiKey,
    createOrganization,
    createProject,
    signUp,
    type Account,
} from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

const MINUTE_MS = 60_000;

function read(path: string, key?: string) {
    const call = request(app).get(`/api/read${path}`);
    return key === undefined ? call : call.set("Authorization", `Bearer ${key}`);
}

describe("read routes", () => {
    let owner: Account;
    let organizationId: string;
    let projectId: string;
    let readKey: { id: string; key: string };

    beforeEach(async () => {
        await resetDatabase();
        owner = await signUp("owner@example.com");
        organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "checkout-api");
        readKey = await createApiKey(owner, organizationId, projectId, "READ");
    });

    async function traffic(id: string, requests: number, serverErrors: number, minutesAgo = 5) {
        const latency = new Array<number>(BAND_COUNT).fill(0);
        latency[bandFor(10_000)] = requests;

        await prisma.routeMinute.create({
            data: {
                projectId: id,
                minute: floorToMinute(new Date(Date.now() - minutesAgo * MINUTE_MS)),
                route: "/orders/:id",
                method: "GET",
                requests,
                clientErrors: 0,
                serverErrors,
                durationSumUs: BigInt(10_000 * requests),
                durationMaxUs: 10_000,
                latency,
            },
        });
    }

    it("answers the same overview as the dashboard", async () => {
        await traffic(projectId, 40, 10);
        await traffic(projectId, 20, 0, 90);

        const agent = await read("/overview?range=1h", readKey.key);
        const dashboard = await request(app)
            .get(`/api/orgs/${organizationId}/projects/${projectId}/metrics/overview?range=1h`)
            .set("Authorization", `Bearer ${owner.token}`);

        expect(agent.status).toBe(200);
        expect(agent.body).toMatchObject({
            requests: 40,
            errorRate: 0.25,
            previous: { requests: 20 },
        });
        expect(agent.body).toEqual(dashboard.body);
    });

    it("only shows the project the key belongs to", async () => {
        const otherId = await createProject(owner, organizationId, "search-api");
        await traffic(otherId, 99, 99);
        await traffic(projectId, 3, 0);

        const response = await read(
            `/overview?range=1h&projectId=${otherId}&organizationId=${organizationId}`,
            readKey.key,
        );

        expect(response.body).toMatchObject({ requests: 3, errorRate: 0 });
    });

    it("answers every wrong key the same way", async () => {
        const ingest = await createApiKey(owner, organizationId, projectId, "INGEST");
        const revoked = await createApiKey(owner, organizationId, projectId, "READ");
        await prisma.apiKey.update({
            where: { id: revoked.id },
            data: { revokedAt: new Date() },
        });

        for (const key of [undefined, "visor_read_unknown", ingest.key, revoked.key, owner.token]) {
            const response = await read("/overview", key);

            expect(response.status).toBe(401);
            expect(response.body).toEqual({ error: "Invalid api key" });
        }
    });

    it("doesn't open any other door with a read key", async () => {
        const authorization = `Bearer ${readKey.key}`;
        const project = `/api/orgs/${organizationId}/projects/${projectId}`;
        const answers = await Promise.all([
            request(app).get(`${project}/metrics/overview`).set("Authorization", authorization),
            request(app).delete(project).set("Authorization", authorization),
            request(app)
                .post("/api/deploys")
                .set("Authorization", authorization)
                .send({ version: "v1" }),
        ]);

        expect(answers.map((answer) => answer.status)).toEqual([401, 401, 401]);
        expect(await prisma.project.count()).toBe(1);
    });

    it("records when the key was last used", async () => {
        await read("/overview", readKey.key);

        const { lastUsedAt } = await prisma.apiKey.findUniqueOrThrow({
            where: { id: readKey.id },
        });
        expect(lastUsedAt).not.toBeNull();
    });

    it("rejects an unknown range", async () => {
        expect((await read("/overview?range=99y", readKey.key)).status).toBe(400);
    });

    async function bug(name: string, project = projectId): Promise<string> {
        const now = new Date();
        const issue = await prisma.issue.create({
            data: {
                projectId: project,
                fingerprint: name,
                type: "TypeError",
                message: name,
                culprit: `${name} (src/${name}.ts)`,
                count: 1,
                firstSeenAt: now,
                lastSeenAt: now,
            },
        });
        await prisma.errorEvent.create({
            data: {
                id: randomUUID(),
                projectId: project,
                issueId: issue.id,
                method: "POST",
                route: "/pay",
                type: "TypeError",
                message: name,
                stack: [{ function: name, file: `src/${name}.ts`, line: 4, column: 2, app: true }],
                startedAt: now,
            },
        });

        return issue.id;
    }

    function dashboard(path: string) {
        return request(app)
            .get(`/api/orgs/${organizationId}/projects/${projectId}${path}`)
            .set("Authorization", `Bearer ${owner.token}`);
    }

    it("lists the same bugs as the dashboard, and none from other projects", async () => {
        const otherId = await createProject(owner, organizationId, "search-api");
        await bug("mine");
        await bug("theirs", otherId);

        const agent = await read("/issues", readKey.key);

        expect(agent.status).toBe(200);
        expect(agent.body).toMatchObject({ openCount: 1, issues: [{ message: "mine" }] });
        expect(agent.body).toEqual((await dashboard("/issues")).body);
        expect((await read("/issues?status=resolved", readKey.key)).body).toMatchObject({
            resolvedCount: 0,
            issues: [],
        });
    });

    it("answers one bug like the dashboard, but never another project's", async () => {
        const mine = await bug("mine");
        const theirs = await bug(
            "theirs",
            await createProject(owner, organizationId, "search-api"),
        );

        const agent = await read(`/issues/${mine}?range=7d`, readKey.key);

        expect(agent.body).toMatchObject({
            message: "mine",
            routes: [{ method: "POST", route: "/pay", count: 1 }],
        });
        expect(agent.body).toEqual((await dashboard(`/issues/${mine}?range=7d`)).body);

        const refused = await read(`/issues/${theirs}`, readKey.key);
        expect(refused.status).toBe(404);
        expect(refused.body).toEqual({ error: "Issue not found" });
    });

    it("can't change a bug", async () => {
        const id = await bug("mine");
        const response = await request(app)
            .patch(`/api/read/issues/${id}`)
            .set("Authorization", `Bearer ${readKey.key}`)
            .send({ status: "resolved" });

        expect(response.status).toBe(404);
        expect((await prisma.issue.findUniqueOrThrow({ where: { id } })).status).toBe("OPEN");
    });

    it("answers route numbers like the dashboard, only for its own project", async () => {
        const otherId = await createProject(owner, organizationId, "search-api");
        await traffic(projectId, 40, 10);
        await traffic(otherId, 99, 99);

        const list = await read("/routes?range=1h", readKey.key);
        const detail = await read(
            "/route?range=1h&method=GET&route=%2Forders%2F%3Aid",
            readKey.key,
        );

        expect(list.body).toMatchObject([
            { method: "GET", route: "/orders/:id", requests: 40, errorRate: 0.25 },
        ]);
        expect(list.body).toEqual((await dashboard("/metrics/routes?range=1h")).body);
        expect(detail.body).toMatchObject({ route: "/orders/:id", requests: 40 });
        expect((await read("/route?range=1h", readKey.key)).status).toBe(400);
    });

    it("lists the same deploys as the dashboard, and none from other projects", async () => {
        const otherId = await createProject(owner, organizationId, "search-api");
        const deployedAt = new Date(Date.now() - 60 * MINUTE_MS);
        await prisma.deploy.createMany({
            data: [
                { projectId, version: "v2", deployedAt },
                { projectId: otherId, version: "theirs", deployedAt },
            ],
        });

        const agent = await read("/deploys", readKey.key);

        expect(agent.body).toMatchObject([{ version: "v2", verdict: "UNKNOWN" }]);
        expect(agent.body).toEqual((await dashboard("/deploys")).body);
    });

    it("lists the same alerts as the dashboard, without slack or email settings", async () => {
        const otherId = await createProject(owner, organizationId, "search-api");
        const alert = { kind: "ERROR_RATE" as const, startedAt: new Date(), value: 0.4 };
        await prisma.alert.createMany({
            data: [
                { ...alert, projectId },
                { ...alert, projectId: otherId, value: 0.9 },
            ],
        });

        const agent = await read("/alerts", readKey.key);

        expect(agent.body).toMatchObject([{ kind: "ERROR_RATE", value: 0.4, endedAt: null }]);
        expect(agent.body).toHaveLength(1);
        expect(agent.body).toEqual((await dashboard("/alerts/history")).body);
        expect(JSON.stringify(agent.body)).not.toMatch(/slack|email/i);
    });

    it("limits how often one key can ask, without slowing down the others", async () => {
        const other = await createApiKey(owner, organizationId, projectId, "READ");
        readRateLimiter.consume(readKey.id, 60);

        const refused = await read("/overview", readKey.key);

        expect(refused.status).toBe(429);
        expect(refused.headers["retry-after"]).toBe("1");
        expect((await read("/overview", other.key)).status).toBe(200);
    });
});
