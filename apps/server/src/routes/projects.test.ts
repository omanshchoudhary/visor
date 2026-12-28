import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { EVENT_CONTRACT_VERSION } from "@visorhq/contract";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import {
    addMember,
    createApiKey,
    createOrganization,
    createProject,
    signUp,
    type Account,
} from "../test/api.ts";
import { resetDatabase, untilWaitingForLock } from "../test/database.ts";

describe("project routes", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("creates a project", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await request(app)
            .post(`/api/orgs/${organizationId}/projects`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "checkout-api" });

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            id: expect.any(String) as string,
            name: "checkout-api",
            organizationId,
            createdAt: expect.any(String) as string,
        });
    });

    it("rejects a duplicate name in the same organization", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await createProject(owner, organizationId, "checkout-api");

        const response = await request(app)
            .post(`/api/orgs/${organizationId}/projects`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "checkout-api" });

        expect(response.status).toBe(409);
        expect(response.body).toEqual({ error: "Project name already taken" });
    });

    it("allows the same name in a different organization", async () => {
        const owner = await signUp("owner@example.com");
        const first = await createOrganization(owner, "Acme");
        const second = await createOrganization(owner, "Globex");
        await createProject(owner, first, "checkout-api");

        const response = await request(app)
            .post(`/api/orgs/${second}/projects`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "checkout-api" });

        expect(response.status).toBe(201);
    });

    it("returns 400 for a blank name", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await request(app)
            .post(`/api/orgs/${organizationId}/projects`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "" });

        expect(response.status).toBe(400);
    });

    it("lists only the projects in that organization", async () => {
        const owner = await signUp("owner@example.com");
        const first = await createOrganization(owner, "Acme");
        const second = await createOrganization(owner, "Globex");
        await createProject(owner, first, "checkout-api");
        await createProject(owner, first, "search-api");
        await createProject(owner, second, "billing-api");

        const response = await request(app)
            .get(`/api/orgs/${first}/projects`)
            .set("Authorization", `Bearer ${owner.token}`);
        const body = response.body as { name: string }[];

        expect(response.status).toBe(200);
        expect(body.map((project) => project.name)).toEqual(["checkout-api", "search-api"]);
    });

    it("hides a project belonging to another organization", async () => {
        const owner = await signUp("owner@example.com");
        const stranger = await signUp("stranger@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const strangerOrganizationId = await createOrganization(stranger, "Initech");
        const projectId = await createProject(owner, organizationId, "checkout-api");

        const throughOwnOrganization = await request(app)
            .get(`/api/orgs/${strangerOrganizationId}/projects/${projectId}`)
            .set("Authorization", `Bearer ${stranger.token}`);
        const throughOtherOrganization = await request(app)
            .get(`/api/orgs/${organizationId}/projects/${projectId}`)
            .set("Authorization", `Bearer ${stranger.token}`);

        expect(throughOwnOrganization.status).toBe(404);
        expect(throughOwnOrganization.body).toEqual({ error: "Project not found" });
        expect(throughOtherOrganization.status).toBe(404);
        expect(throughOtherOrganization.body).toEqual({ error: "Organization not found" });
    });

    it("lets a viewer read but not create", async () => {
        const owner = await signUp("owner@example.com");
        const viewer = await signUp("viewer@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(viewer, organizationId, "VIEWER");
        await createProject(owner, organizationId, "checkout-api");

        const listed = await request(app)
            .get(`/api/orgs/${organizationId}/projects`)
            .set("Authorization", `Bearer ${viewer.token}`);
        const created = await request(app)
            .post(`/api/orgs/${organizationId}/projects`)
            .set("Authorization", `Bearer ${viewer.token}`)
            .send({ name: "search-api" });

        expect(listed.status).toBe(200);
        expect(created.status).toBe(403);
    });

    it("lets a member rename but not delete", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");
        const projectId = await createProject(owner, organizationId, "checkout-api");

        const renamed = await request(app)
            .patch(`/api/orgs/${organizationId}/projects/${projectId}`)
            .set("Authorization", `Bearer ${member.token}`)
            .send({ name: "orders-api" });
        const deleted = await request(app)
            .delete(`/api/orgs/${organizationId}/projects/${projectId}`)
            .set("Authorization", `Bearer ${member.token}`);

        expect(renamed.status).toBe(200);
        expect((renamed.body as { name: string }).name).toBe("orders-api");
        expect(deleted.status).toBe(403);
    });

    it("rejects renaming a project to a name that is taken", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await createProject(owner, organizationId, "checkout-api");
        const projectId = await createProject(owner, organizationId, "orders-api");

        const response = await request(app)
            .patch(`/api/orgs/${organizationId}/projects/${projectId}`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "checkout-api" });

        expect(response.status).toBe(409);
        expect(response.body).toEqual({ error: "Project name already taken" });
    });

    it("lets an admin delete a project", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const projectId = await createProject(owner, organizationId, "checkout-api");

        const deleted = await request(app)
            .delete(`/api/orgs/${organizationId}/projects/${projectId}`)
            .set("Authorization", `Bearer ${owner.token}`);
        const afterDelete = await request(app)
            .get(`/api/orgs/${organizationId}/projects/${projectId}`)
            .set("Authorization", `Bearer ${owner.token}`);

        expect(deleted.status).toBe(204);
        expect(afterDelete.status).toBe(404);
    });

    it("returns 401 without an access token", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await request(app).get(`/api/orgs/${organizationId}/projects`);

        expect(response.status).toBe(401);
    });

    describe("deleting", () => {
        let owner: Account;
        let organizationId: string;
        let projectId: string;
        let key: string;

        beforeEach(async () => {
            owner = await signUp("owner@example.com");
            organizationId = await createOrganization(owner, "Acme");
            projectId = await createProject(owner, organizationId, "checkout-api");
            key = (await createApiKey(owner, organizationId, projectId)).key;
        });

        function remove(account: Account, throughOrganizationId = organizationId) {
            return request(app)
                .delete(`/api/orgs/${throughOrganizationId}/projects/${projectId}`)
                .set("Authorization", `Bearer ${account.token}`);
        }

        function send(apiKey: string, { errorsOnly = false } = {}) {
            const at = { id: randomUUID(), method: "GET", startedAt: Date.now() };

            return request(app)
                .post("/api/ingest")
                .set("Authorization", `Bearer ${apiKey}`)
                .send({
                    version: EVENT_CONTRACT_VERSION,
                    events: errorsOnly
                        ? []
                        : [{ ...at, route: "/users/:id", statusCode: 200, durationUs: 1000 }],
                    errors: errorsOnly
                        ? [{ ...at, route: "/users/:id", type: "Error", message: "no", stack: "" }]
                        : [],
                });
        }

        // one row at least in every table that belongs to a project
        async function fill(id: string, userId: string): Promise<void> {
            const at = new Date();
            const issueId = randomUUID();
            const request = { projectId: id, route: "/users/:id", method: "GET" };
            const metrics = {
                ...request,
                requests: 1,
                clientErrors: 0,
                serverErrors: 0,
                durationSumUs: 1000n,
                durationMaxUs: 1000,
                latency: [1],
            };

            await prisma.event.create({
                data: {
                    ...request,
                    id: randomUUID(),
                    statusCode: 200,
                    durationUs: 1000,
                    startedAt: at,
                },
            });
            await prisma.routeMinute.create({ data: { ...metrics, minute: at } });
            await prisma.routeHour.create({ data: { ...metrics, hour: at } });
            await prisma.routeDay.create({ data: { ...metrics, day: at } });
            await prisma.issue.create({
                data: {
                    id: issueId,
                    projectId: id,
                    fingerprint: "same in both",
                    type: "Error",
                    message: "no",
                    culprit: "src/users.ts",
                    firstSeenAt: at,
                    lastSeenAt: at,
                },
            });
            await prisma.errorEvent.create({
                data: {
                    ...request,
                    id: randomUUID(),
                    issueId,
                    type: "Error",
                    message: "no",
                    stack: [],
                    startedAt: at,
                },
            });
            await prisma.deploy.create({ data: { projectId: id, version: "v1", deployedAt: at } });
            await prisma.alert.create({
                data: {
                    projectId: id,
                    kind: "SLOW",
                    startedAt: at,
                    messages: { create: { phase: "START", channel: "SLACK", nextAttemptAt: at } },
                },
            });
            await prisma.alertEmail.create({ data: { projectId: id, userId } });
            await prisma.slackConnection.create({
                data: { projectId: id, encryptedUrl: "x", ending: "x" },
            });
        }

        async function rowsOf(id: string): Promise<Record<string, number>> {
            const tables = await prisma.$queryRaw<{ name: string }[]>`
                SELECT table_name::text AS name FROM information_schema.columns
                WHERE table_schema = 'public' AND column_name = 'projectId'
            `;
            const rows: Record<string, number> = {
                AlertMessage: await prisma.alertMessage.count({
                    where: { alert: { projectId: id } },
                }),
            };

            for (const { name } of tables) {
                const [found] = await prisma.$queryRawUnsafe<{ count: number }[]>(
                    `SELECT count(*)::int AS count FROM "${name}" WHERE "projectId" = $1`,
                    id,
                );
                rows[name] = found?.count ?? 0;
            }

            return rows;
        }

        // runs the call against a project row held by another transaction
        async function whileHolding<T>(
            hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
            call: () => PromiseLike<T>,
            check?: () => Promise<void>,
        ): Promise<T> {
            const { pending } = await prisma.$transaction(async (tx) => {
                await hold(tx);
                const pending = Promise.resolve(call());
                await untilWaitingForLock();
                await check?.();

                return { pending };
            });

            return pending;
        }

        it("refuses viewers and members and changes nothing", async () => {
            await fill(projectId, owner.userId);
            const before = await rowsOf(projectId);

            for (const role of ["VIEWER", "MEMBER"] as const) {
                const account = await signUp(`${role.toLowerCase()}@example.com`);
                await addMember(account, organizationId, role);

                const response = await remove(account);

                expect(response.status).toBe(403);
                expect(response.body).toEqual({ error: "Forbidden" });
            }
            expect(await rowsOf(projectId)).toEqual(before);
            expect((await send(key)).status).toBe(202);
        });

        it("lets an admin who did not create the project delete it", async () => {
            const admin = await signUp("admin@example.com");
            await addMember(admin, organizationId, "ADMIN");

            expect((await remove(admin)).status).toBe(204);
            expect(await prisma.project.count()).toBe(0);
        });

        it("hides another organization's project and changes nothing", async () => {
            const stranger = await signUp("stranger@example.com");
            const strangerOrganizationId = await createOrganization(stranger, "Initech");
            await fill(projectId, owner.userId);
            const before = await rowsOf(projectId);

            const throughOwn = await remove(stranger, strangerOrganizationId);
            const throughOther = await remove(stranger);

            expect(throughOwn.status).toBe(404);
            expect(throughOwn.body).toEqual({ error: "Project not found" });
            expect(throughOther.status).toBe(404);
            expect(throughOther.body).toEqual({ error: "Organization not found" });
            expect(await rowsOf(projectId)).toEqual(before);
            expect((await send(key)).status).toBe(202);
        });

        it("leaves nothing behind and does not touch the project next to it", async () => {
            const neighbourId = await createProject(owner, organizationId, "search-api");
            const neighbour = await createApiKey(owner, organizationId, neighbourId);
            await fill(projectId, owner.userId);
            await fill(neighbourId, owner.userId);
            const before = await rowsOf(neighbourId);
            // a table left empty here would pass without being checked
            expect(Object.values(before)).not.toContain(0);
            expect(await rowsOf(projectId)).toEqual(before);

            expect((await remove(owner)).status).toBe(204);

            expect(Object.values(await rowsOf(projectId)).filter((count) => count > 0)).toEqual([]);
            expect(await rowsOf(neighbourId)).toEqual(before);
            expect((await send(key)).status).toBe(401);
            expect((await send(neighbour.key)).status).toBe(202);
        });

        const owners: [string, () => PromiseLike<{ status: number }>][] = [
            ["project", () => remove(owner)],
            [
                "organization",
                () =>
                    request(app)
                        .delete(`/api/orgs/${organizationId}`)
                        .set("Authorization", `Bearer ${owner.token}`),
            ],
            [
                "account",
                () =>
                    request(app)
                        .delete("/api/users/me")
                        .set("Authorization", `Bearer ${owner.token}`),
            ],
        ];

        it.each(owners)(
            "refuses the keys and clears the big tables before it locks the %s",
            async (_name, call) => {
                await fill(projectId, owner.userId);

                const response = await whileHolding(
                    (tx) => tx.$executeRaw`SELECT 1 FROM "Project" FOR KEY SHARE`,
                    call,
                    async () => {
                        const { Event, ErrorEvent, RouteMinute, RouteHour, RouteDay } =
                            await rowsOf(projectId);

                        expect({ Event, ErrorEvent, RouteMinute, RouteHour, RouteDay }).toEqual({
                            Event: 0,
                            ErrorEvent: 0,
                            RouteMinute: 0,
                            RouteHour: 0,
                            RouteDay: 0,
                        });
                        expect((await send(key)).status).toBe(401);
                    },
                );

                expect(response.status).toBe(204);
                expect(await prisma.project.count()).toBe(0);
            },
        );

        it("clears nothing when the account can't be deleted yet", async () => {
            const member = await signUp("member@example.com");
            await addMember(member, organizationId, "MEMBER");
            await fill(projectId, owner.userId);
            const before = await rowsOf(projectId);

            const response = await request(app)
                .delete("/api/users/me")
                .set("Authorization", `Bearer ${owner.token}`);

            expect(response.status).toBe(409);
            expect(await rowsOf(projectId)).toEqual(before);
            expect((await send(key)).status).toBe(202);
        });

        it("refuses what was on its way in when the project went away", async () => {
            const calls = [
                () => send(key),
                () => send(key, { errorsOnly: true }),
                () =>
                    request(app)
                        .post("/api/deploys")
                        .set("Authorization", `Bearer ${key}`)
                        .send({ version: "v2" }),
            ];

            for (const [index, call] of calls.entries()) {
                const id = await createProject(owner, organizationId, `gone-${index}`);
                key = (await createApiKey(owner, organizationId, id)).key;

                const response = await whileHolding(
                    (tx) => tx.project.delete({ where: { id } }),
                    call,
                );

                expect(response.status).toBe(401);
                expect(response.body).toEqual({ error: "Invalid api key" });
                expect(Object.values(await rowsOf(id)).filter((count) => count > 0)).toEqual([]);
            }
        });

        it("accepts a batch whose key goes away right after it was stored", async () => {
            const response = await whileHolding(
                (tx) => tx.apiKey.deleteMany({ where: { projectId } }),
                () => send(key),
            );

            expect(response.status).toBe(202);
            expect(await prisma.event.count()).toBe(1);
        });
    });

    describe("activity", () => {
        async function activity(token: string, organizationId: string, projectId: string) {
            return request(app)
                .get(`/api/orgs/${organizationId}/projects/${projectId}/activity`)
                .set("Authorization", `Bearer ${token}`);
        }

        it("has no last event before the sdk sends anything", async () => {
            const owner = await signUp("owner@example.com");
            const organizationId = await createOrganization(owner, "Acme");
            const projectId = await createProject(owner, organizationId, "checkout-api");

            const response = await activity(owner.token, organizationId, projectId);

            expect(response.status).toBe(200);
            expect(response.body).toEqual({ lastEvent: null, hasHistory: false });
        });

        it("answers with the most recent event once events arrive", async () => {
            const owner = await signUp("owner@example.com");
            const organizationId = await createOrganization(owner, "Acme");
            const projectId = await createProject(owner, organizationId, "checkout-api");
            const base = { projectId, method: "GET", statusCode: 200, durationUs: 1000 };
            await prisma.event.createMany({
                data: [
                    {
                        ...base,
                        id: randomUUID(),
                        route: "/old",
                        startedAt: new Date("2026-12-06T10:00:00Z"),
                    },
                    {
                        ...base,
                        id: randomUUID(),
                        route: "/users/:id",
                        startedAt: new Date("2026-12-06T10:05:00Z"),
                    },
                ],
            });

            const response = await activity(owner.token, organizationId, projectId);

            expect(response.body).toEqual({
                lastEvent: {
                    route: "/users/:id",
                    method: "GET",
                    statusCode: 200,
                    startedAt: "2026-12-06T10:05:00.000Z",
                },
                hasHistory: true,
            });
        });

        it("remembers a quiet project by the numbers it still has", async () => {
            const owner = await signUp("owner@example.com");
            const organizationId = await createOrganization(owner, "Acme");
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
            const at = new Date("2026-12-06T00:00:00Z");
            const levels = {
                minute: (projectId: string) =>
                    prisma.routeMinute.create({ data: { ...metrics, projectId, minute: at } }),
                hour: (projectId: string) =>
                    prisma.routeHour.create({ data: { ...metrics, projectId, hour: at } }),
                day: (projectId: string) =>
                    prisma.routeDay.create({ data: { ...metrics, projectId, day: at } }),
            };

            for (const [name, store] of Object.entries(levels)) {
                const projectId = await createProject(owner, organizationId, name);
                await store(projectId);

                const response = await activity(owner.token, organizationId, projectId);

                expect(response.body).toEqual({ lastEvent: null, hasHistory: true });
            }
        });

        it("hides another organization's project", async () => {
            const owner = await signUp("owner@example.com");
            const stranger = await signUp("stranger@example.com");
            const organizationId = await createOrganization(owner, "Acme");
            const projectId = await createProject(owner, organizationId, "checkout-api");

            const response = await activity(stranger.token, organizationId, projectId);

            expect(response.status).toBe(404);
        });
    });
});
