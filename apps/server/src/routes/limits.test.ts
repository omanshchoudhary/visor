import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { sendMail } from "../services/mailer.ts";
import { addMember, createApiKey, createOrganization, createProject, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

vi.mock("../services/mailer.ts", () => ({ sendMail: vi.fn() }));

const tryLogin = (email: string, password: string) =>
    request(app).post("/api/auth/login").send({ email, password });

describe("limits", () => {
    beforeEach(async () => {
        await resetDatabase();
        vi.mocked(sendMail).mockReset().mockResolvedValue(undefined);
    });

    it("stops password guessing after 10 tries, for that account only", async () => {
        await signUp("owner@example.com");
        await signUp("other@example.com");

        for (let attempt = 0; attempt < 10; attempt += 1) {
            expect((await tryLogin("owner@example.com", "wrong")).status).toBe(401);
        }

        const blocked = await tryLogin("OWNER@example.com", "password1");
        expect(blocked.status).toBe(429);
        expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
        expect((await tryLogin("other@example.com", "password1")).status).toBe(200);
    });

    it("counts guesses at an unknown email too, so the limit reveals nothing", async () => {
        const statuses = [];

        for (let attempt = 0; attempt < 11; attempt += 1) {
            statuses.push((await tryLogin("ghost@example.com", "wrong")).status);
        }

        expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
        expect(statuses[10]).toBe(429);
    });

    it("ignores a forwarded address when no proxy is trusted", async () => {
        const statuses = [];

        for (let attempt = 0; attempt < 11; attempt += 1) {
            const answer = await tryLogin("ghost@example.com", "wrong").set(
                "X-Forwarded-For",
                `192.0.2.${attempt}`,
            );
            statuses.push(answer.status);
        }

        expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
        expect(statuses[10]).toBe(429);
    });

    it("starts the count over after a successful login", async () => {
        await signUp("owner@example.com");

        for (let round = 0; round < 2; round += 1) {
            for (let attempt = 0; attempt < 9; attempt += 1) {
                await tryLogin("owner@example.com", "wrong");
            }
            expect((await tryLogin("owner@example.com", "password1")).status).toBe(200);
        }
    });

    it("limits sign-ups in a burst", async () => {
        const answers = await Promise.all(
            Array.from({ length: 55 }, (_, index) =>
                request(app)
                    .post("/api/auth/register")
                    .send({ email: `u${index}@example.com`, name: "U", password: "password1" }),
            ),
        );

        expect(answers.filter((answer) => answer.status === 201)).toHaveLength(50);
        expect(answers.filter((answer) => answer.status === 429)).toHaveLength(5);
    });

    it("limits how many invites one user can mail out", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const statuses = [];

        for (let index = 0; index < 21; index += 1) {
            const answer = await request(app)
                .post(`/api/orgs/${organizationId}/invites`)
                .set("Authorization", `Bearer ${owner.token}`)
                .send({ email: `guest${index}@example.com`, role: "VIEWER" });
            statuses.push(answer.status);
        }

        expect(statuses.filter((status) => status === 201)).toHaveLength(20);
        expect(statuses.at(-1)).toBe(429);
        expect(sendMail).toHaveBeenCalledTimes(20);
    });

    it("refuses names that are too long or hold a null byte", async () => {
        const owner = await signUp("owner@example.com");
        const create = (name: string) =>
            request(app)
                .post("/api/orgs")
                .set("Authorization", `Bearer ${owner.token}`)
                .send({ name });

        expect((await create("x".repeat(100))).status).toBe(201);
        expect((await create("x".repeat(101))).status).toBe(400);
        expect((await create("a\0b")).status).toBe(400);

        const organizationId = await createOrganization(owner, "Acme");
        const project = await request(app)
            .post(`/api/orgs/${organizationId}/projects`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "x".repeat(101) });
        expect(project.status).toBe(400);
    });

    it("answers 400, not 500, to a null byte in the address", async () => {
        const owner = await signUp("owner@example.com");
        const answer = await request(app)
            .get("/api/orgs/%00/members")
            .set("Authorization", `Bearer ${owner.token}`);

        expect(answer.status).toBe(400);
    });
});

describe("clashing changes", () => {
    beforeEach(resetDatabase);

    it("deletes many accounts at the same moment without a server error", async () => {
        const accounts = await Promise.all(
            Array.from({ length: 15 }, (_, index) => signUp(`u${index}@example.com`)),
        );
        const answers = await Promise.all(
            accounts.map((account) =>
                request(app)
                    .delete("/api/users/me")
                    .set("Authorization", `Bearer ${account.token}`),
            ),
        );

        expect(answers.map((answer) => answer.status)).toEqual(accounts.map(() => 204));
        expect(await prisma.user.count()).toBe(0);
    });

    it("keeps one admin when two demote each other, and tells the other one why", async () => {
        for (let round = 0; round < 5; round += 1) {
            await resetDatabase();
            const first = await signUp("first@example.com");
            const second = await signUp("second@example.com");
            const organizationId = await createOrganization(first, "Acme");
            await addMember(second, organizationId, "ADMIN");
            const demote = (actor: typeof first, target: typeof first) =>
                request(app)
                    .patch(`/api/orgs/${organizationId}/members/${target.userId}`)
                    .set("Authorization", `Bearer ${actor.token}`)
                    .send({ role: "VIEWER" });

            const answers = await Promise.all([demote(first, second), demote(second, first)]);

            expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
            expect(answers.every((answer) => answer.status < 500)).toBe(true);
            expect(
                await prisma.membership.count({ where: { organizationId, role: "ADMIN" } }),
            ).toBe(1);
        }
    });
});

describe("ingest text postgres can't store", () => {
    it("keeps the batch and replaces what it can't store", async () => {
        await resetDatabase();
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const projectId = await createProject(owner, organizationId, "api");
        const { key } = await createApiKey(owner, organizationId, projectId);
        const startedAt = Date.now();
        const base = { method: "GET", startedAt };
        const id = (index: number) => `00000000-0000-4000-8000-00000000000${index}`;

        const answer = await request(app)
            .post("/api/ingest")
            .set("Authorization", `Bearer ${key}`)
            .send({
                version: 1,
                events: [
                    { ...base, id: id(1), route: "/ok", statusCode: 200, durationUs: 1 },
                    { ...base, id: id(2), route: "/a\0b", statusCode: 200, durationUs: 1 },
                    {
                        ...base,
                        id: id(3),
                        route: `/${"x".repeat(9000)}`,
                        statusCode: 200,
                        durationUs: 1,
                    },
                ],
                errors: [
                    {
                        ...base,
                        id: id(4),
                        route: "/ok",
                        type: "Error",
                        message: "bad \0 byte",
                        stack: "Error: bad\n    at a\0b\ud83d (src/pay.js:1:1)",
                    },
                ],
            });

        expect(answer.status).toBe(202);
        expect(answer.body).toEqual({ received: 4, stored: 4 });
        const routes = (await prisma.event.findMany({ orderBy: { id: "asc" } })).map(
            (event) => event.route,
        );
        expect(routes.slice(0, 2)).toEqual(["/ok", "/a\uFFFDb"]);
        expect(routes[2]).toHaveLength(500);
        expect((await prisma.issue.findFirstOrThrow()).message).toBe("bad \uFFFD byte");
    });
});
