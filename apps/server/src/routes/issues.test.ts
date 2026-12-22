import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { EVENT_CONTRACT_VERSION } from "@visorhq/contract";

import { app } from "../app.ts";
import { config } from "../config.ts";
import { prisma } from "../db.ts";
import type { IssueDetail, IssueList, IssueSummary } from "../services/project-issues.ts";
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
const HOUR_MS = 3_600_000;

describe("issue routes", () => {
    let owner: Account;
    let organizationId: string;
    let projectId: string;

    beforeEach(async () => {
        await resetDatabase();
        owner = await signUp("owner@example.com");
        organizationId = await createOrganization(owner, "Acme");
        projectId = await createProject(owner, organizationId, "checkout-api");
    });

    function url(path = "", project = projectId, organization = organizationId) {
        return `/api/orgs/${organization}/projects/${project}/issues${path}`;
    }

    function get(path = "", account = owner) {
        return request(app).get(url(path)).set("Authorization", `Bearer ${account.token}`);
    }

    function patch(issueId: string, status: string, account = owner) {
        return request(app)
            .patch(url(`/${issueId}`))
            .set("Authorization", `Bearer ${account.token}`)
            .send({ status });
    }

    type Seen = { ago: number; method?: string; route?: string };

    async function issue(name: string, seen: Seen[], project = projectId): Promise<string> {
        const times = seen.map(({ ago }) => new Date(Date.now() - ago));
        const created = await prisma.issue.create({
            data: {
                projectId: project,
                fingerprint: name,
                type: "TypeError",
                message: name,
                culprit: `${name} (src/${name}.ts)`,
                count: seen.length,
                firstSeenAt: new Date(Math.min(...times.map(Number))),
                lastSeenAt: new Date(Math.max(...times.map(Number))),
            },
        });
        await prisma.errorEvent.createMany({
            data: seen.map((item, index) => ({
                id: randomUUID(),
                projectId: project,
                issueId: created.id,
                method: item.method ?? "GET",
                route: item.route ?? "/orders/:id",
                type: "TypeError",
                message: `${name} ${index}`,
                stack: [
                    { function: name, file: `src/${name}.ts`, line: 4, column: 2, app: true },
                    {
                        function: "next",
                        file: "node_modules/router/index.js",
                        line: 9,
                        column: 1,
                        app: false,
                    },
                ],
                startedAt: times[index] ?? new Date(),
            })),
        });

        return created.id;
    }

    async function throwError(key: string, startedAt = Date.now()) {
        return request(app)
            .post("/api/ingest")
            .set("Authorization", `Bearer ${key}`)
            .send({
                version: EVENT_CONTRACT_VERSION,
                events: [],
                errors: [
                    {
                        id: randomUUID(),
                        route: "/pay",
                        method: "POST",
                        type: "Error",
                        message: "boom",
                        stack: "Error: boom\n    at charge (src/pay.ts:10:2)",
                        startedAt,
                    },
                ],
            });
    }

    it("puts the issue with the most errors in the range first", async () => {
        await issue("old-and-loud", [
            { ago: 5 * HOUR_MS },
            { ago: 6 * HOUR_MS },
            { ago: 7 * HOUR_MS },
        ]);
        await issue("recent", [{ ago: MINUTE_MS }, { ago: 2 * MINUTE_MS }]);

        const hour = (await get("?range=1h")).body as IssueList;
        const day = (await get("?range=24h")).body as IssueList;

        expect(hour.issues.map((item) => [item.message, item.rangeCount, item.totalCount])).toEqual(
            [
                ["recent", 2, 2],
                ["old-and-loud", 0, 3],
            ],
        );
        expect(day.issues.map((item) => item.message)).toEqual(["old-and-loud", "recent"]);
        expect(day).toMatchObject({
            openCount: 2,
            resolvedCount: 0,
            keptDays: config.RETENTION_EVENTS_DAYS,
        });
    });

    it("shows how each issue spread over the range, oldest first", async () => {
        await issue("busy", [
            { ago: 0 },
            { ago: 30 * MINUTE_MS },
            { ago: 23 * HOUR_MS + 30 * MINUTE_MS },
            { ago: 40 * HOUR_MS },
        ]);
        await issue("quiet", [{ ago: 40 * HOUR_MS }]);

        const { issues } = (await get("?range=24h")).body as IssueList;
        const [busy, quiet] = issues;

        expect(busy?.trend).toHaveLength(24);
        expect(busy?.trend[0]).toBe(1);
        expect(busy?.trend[23]).toBe(2);
        expect(busy?.trend.reduce((sum, count) => sum + count, 0)).toBe(busy?.rangeCount);
        expect(quiet?.trend).toEqual(new Array(24).fill(0));
    });

    it("lists open issues by default and resolved ones on request", async () => {
        const fixed = await issue("fixed", [{ ago: MINUTE_MS }]);
        await issue("broken", [{ ago: MINUTE_MS }]);
        await patch(fixed, "resolved");

        const open = (await get()).body as IssueList;
        const resolved = (await get("?status=resolved")).body as IssueList;

        expect(open.issues.map((item) => item.message)).toEqual(["broken"]);
        expect(resolved.issues.map((item) => item.message)).toEqual(["fixed"]);
        expect(open).toMatchObject({ openCount: 1, resolvedCount: 1 });
    });

    it("answers an empty list for a project with no issues", async () => {
        const response = await get();

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ openCount: 0, resolvedCount: 0, issues: [] });
    });

    it("answers one issue with its chart, routes and latest error", async () => {
        const id = await issue("charge", [
            { ago: MINUTE_MS, method: "POST", route: "/pay" },
            { ago: 5 * MINUTE_MS, method: "POST", route: "/pay" },
            { ago: 6 * MINUTE_MS },
            { ago: 3 * HOUR_MS },
        ]);

        const response = await get(`/${id}?range=1h`);
        const body = response.body as IssueDetail;

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
            id,
            status: "open",
            regressed: false,
            rangeCount: 3,
            totalCount: 4,
        });
        expect(body.series.reduce((sum, point) => sum + point.count, 0)).toBe(3);
        expect(body.series.length).toBeGreaterThanOrEqual(60);
        expect(body.routes).toEqual([
            { method: "POST", route: "/pay", count: 2 },
            { method: "GET", route: "/orders/:id", count: 1 },
        ]);
        expect(body.latest).toMatchObject({ message: "charge 0", method: "POST", route: "/pay" });
        expect(body.latest?.stack.map((frame) => frame.app)).toEqual([true, false]);
        expect(body.recent).toHaveLength(4);
    });

    it("caps the recent errors at 20, newest first", async () => {
        const id = await issue(
            "busy",
            Array.from({ length: 25 }, (_, index) => ({ ago: (index + 1) * MINUTE_MS })),
        );

        const { recent } = (await get(`/${id}`)).body as IssueDetail;
        const times = recent.map((item) => new Date(item.startedAt).getTime());

        expect(times).toHaveLength(20);
        expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it("still answers an issue whose errors were all pruned", async () => {
        const id = await issue("ancient", [{ ago: MINUTE_MS }]);
        await prisma.errorEvent.deleteMany();

        const response = await get(`/${id}`);

        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({
            totalCount: 1,
            rangeCount: 0,
            latest: null,
            recent: [],
            routes: [],
        });
    });

    it("resolves an issue and reopens it by hand without calling it a regression", async () => {
        const id = await issue("charge", [{ ago: MINUTE_MS }]);

        const resolved = (await patch(id, "resolved")).body as IssueSummary;
        const again = (await patch(id, "resolved")).body as IssueSummary;
        const reopened = (await patch(id, "open")).body as IssueSummary;

        expect(resolved.status).toBe("resolved");
        expect(resolved.resolvedAt).not.toBeNull();
        expect(again.resolvedAt).toBe(resolved.resolvedAt);
        expect(reopened).toMatchObject({ status: "open", regressed: false, resolvedAt: null });
    });

    it("marks a resolved issue as regressed when it happens again, until it is resolved", async () => {
        const { key } = await createApiKey(owner, organizationId, projectId);
        await throwError(key, Date.now() - MINUTE_MS);
        const id = ((await get()).body as IssueList).issues[0]?.id ?? "";
        await patch(id, "resolved");

        await throwError(key, Date.now() - MINUTE_MS);
        expect((await get(`/${id}`)).body).toMatchObject({ status: "resolved", regressed: false });

        await prisma.issue.update({
            where: { id },
            data: { resolvedAt: new Date(Date.now() - 30_000) },
        });
        await throwError(key);
        expect((await get(`/${id}`)).body).toMatchObject({ status: "open", regressed: true });

        expect((await patch(id, "resolved")).body).toMatchObject({
            status: "resolved",
            regressed: false,
            regressedAt: null,
        });
    });

    it("lets members resolve but keeps viewers read only", async () => {
        const id = await issue("charge", [{ ago: MINUTE_MS }]);
        const member = await signUp("member@example.com");
        const viewer = await signUp("viewer@example.com");
        await addMember(member, organizationId, "MEMBER");
        await addMember(viewer, organizationId, "VIEWER");

        expect((await get("", viewer)).status).toBe(200);
        expect((await get(`/${id}`, viewer)).status).toBe(200);
        expect((await patch(id, "resolved", viewer)).status).toBe(403);
        expect((await patch(id, "resolved", member)).status).toBe(200);
    });

    it("hides issues from other organizations and other projects", async () => {
        const id = await issue("charge", [{ ago: MINUTE_MS }]);
        const outsider = await signUp("outsider@example.com");
        const theirOrg = await createOrganization(outsider, "Other");
        const theirProject = await createProject(outsider, theirOrg, "theirs");
        const as = { Authorization: `Bearer ${outsider.token}` };

        expect((await get("", outsider)).status).toBe(404);
        expect((await get(`/${id}`, outsider)).status).toBe(404);
        expect((await patch(id, "resolved", outsider)).status).toBe(404);

        const read = await request(app)
            .get(url(`/${id}`, theirProject, theirOrg))
            .set(as);
        const write = await request(app)
            .patch(url(`/${id}`, theirProject, theirOrg))
            .set(as)
            .send({ status: "resolved" });

        expect(read.status).toBe(404);
        expect(write.status).toBe(404);
        expect((await prisma.issue.findUniqueOrThrow({ where: { id } })).status).toBe("OPEN");
    });

    it("rejects unknown values and requests without a login", async () => {
        const id = await issue("charge", [{ ago: MINUTE_MS }]);

        expect((await get("?range=90d")).status).toBe(400);
        expect((await get("?status=ignored")).status).toBe(400);
        expect((await patch(id, "ignored")).status).toBe(400);
        expect((await get("/not-an-issue")).status).toBe(404);
        expect((await request(app).get(url())).status).toBe(401);
    });
});
