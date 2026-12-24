import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { sendMail } from "../services/mailer.ts";
import { addMember, createOrganization, createProject, signUp, type Account } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

vi.mock("../services/mailer.ts", () => ({ sendMail: vi.fn() }));

const url = "https://hooks.slack.com/services/T000/B000/abcDEF123";

describe("alerts api", () => {
    let admin: Account;
    let member: Account;
    let viewer: Account;
    let stranger: Account;
    let base: string;
    let projectId: string;

    beforeEach(async () => {
        await resetDatabase();
        vi.mocked(sendMail).mockReset().mockResolvedValue(undefined);
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response("ok", { status: 200 }))),
        );
        [admin, member, viewer, stranger] = await Promise.all([
            signUp("admin@example.com"),
            signUp("member@example.com"),
            signUp("viewer@example.com"),
            signUp("stranger@example.com"),
        ]);
        const organizationId = await createOrganization(admin, "Acme");
        await addMember(member, organizationId, "MEMBER");
        await addMember(viewer, organizationId, "VIEWER");
        projectId = await createProject(admin, organizationId, "api");
        base = `/api/orgs/${organizationId}/projects/${projectId}/alerts`;
    });

    const call = (
        account: Account,
        method: "get" | "post" | "patch" | "delete",
        path: string,
        body?: object,
    ) => {
        const agent = request(app);

        return agent[method](`${base}${path}`)
            .set("Authorization", `Bearer ${account.token}`)
            .send(body);
    };

    it("starts a project with four rules, no slack and no emails", async () => {
        const answer = await call(viewer, "get", "");

        expect(answer.status).toBe(200);
        expect(answer.body).toEqual({
            minRequests: 20,
            rules: [
                rule("ERROR_RATE", 0.05, 5),
                rule("SLOW", 1000, 5),
                rule("NEW_ISSUE", null, null),
                rule("REGRESSION", null, null),
            ],
            slack: null,
            email: { available: true, subscribed: false },
        });
    });

    const rule = (kind: string, threshold: number | null, windowMinutes: number | null) => ({
        kind,
        enabled: true,
        threshold,
        windowMinutes,
        firingSince: null,
    });

    it("lets each role do what it should", async () => {
        const actions: [Parameters<typeof call>[1], string, object | undefined, number[]][] = [
            ["get", "", undefined, [200, 200, 200, 404]],
            ["get", "/history", undefined, [200, 200, 200, 404]],
            ["patch", "/rules/SLOW", { threshold: 700 }, [204, 204, 403, 404]],
            ["post", "/slack", { url }, [204, 403, 403, 404]],
            ["post", "/test", { channel: "SLACK" }, [204, 204, 403, 404]],
            ["patch", "/email", { subscribed: true }, [204, 204, 204, 404]],
            ["delete", "/slack", undefined, [204, 403, 403, 404]],
        ];

        for (const [method, path, body, expected] of actions) {
            const statuses = [];
            for (const account of [admin, member, viewer, stranger]) {
                statuses.push((await call(account, method, path, body)).status);
            }
            expect(statuses, `${method} ${path}`).toEqual(expected);
        }
        expect((await request(app).get(base)).status).toBe(401);
    });

    it("never gives the slack link back, and stores it encrypted", async () => {
        await call(admin, "post", "/slack", { url: `  ${url} ` });
        const answer = await call(admin, "get", "");

        expect(answer.body).toMatchObject({ slack: { ending: "F123", error: null } });
        expect(answer.text).not.toContain("abcDEF123");
        const stored = await prisma.slackConnection.findFirstOrThrow();
        expect(JSON.stringify(stored)).not.toContain("abcDEF123");
    });

    it("refuses a link that isn't slack's", async () => {
        const answer = await call(admin, "post", "/slack", { url: "http://localhost:3000/health" });

        expect(answer.status).toBe(400);
        expect(await prisma.slackConnection.count()).toBe(0);
    });

    it("changes a rule, and refuses numbers that make no sense", async () => {
        const good = { threshold: 0.2, windowMinutes: 10 };
        expect((await call(member, "patch", "/rules/ERROR_RATE", good)).status).toBe(204);
        const changed = await call(viewer, "get", "");
        expect((changed.body as { rules: object[] }).rules[0]).toMatchObject(good);

        for (const [kind, bad] of [
            ["ERROR_RATE", { threshold: 0 }],
            ["ERROR_RATE", { threshold: 5 }],
            ["ERROR_RATE", { windowMinutes: 0 }],
            ["ERROR_RATE", { windowMinutes: 61 }],
            ["ERROR_RATE", { windowMinutes: 1.5 }],
            ["SLOW", { threshold: 0 }],
            ["SLOW", { threshold: 60_001 }],
            ["NEW_ISSUE", { enabled: true, threshold: 3 }],
            ["NEW_ISSUE", {}],
            ["OTHER", { enabled: true }],
        ] as const) {
            expect((await call(member, "patch", `/rules/${kind}`, bad)).status, kind).toBe(400);
        }
    });

    it("ends a running alert when its rule is switched off", async () => {
        const alert = await prisma.alert.create({
            data: { projectId, kind: "SLOW", startedAt: new Date(), value: 2000 },
        });
        await prisma.alertRule.update({
            where: { projectId_kind: { projectId, kind: "SLOW" } },
            data: { firingAlertId: alert.id },
        });
        const before = (await call(viewer, "get", "")).body as {
            rules: { firingSince: string | null }[];
        };
        expect(before.rules[1]?.firingSince).toBe(alert.startedAt.toISOString());

        await call(member, "patch", "/rules/SLOW", { enabled: false });

        const [history] = (await call(viewer, "get", "/history")).body as {
            endedAt: string | null;
        }[];
        expect(history?.endedAt).not.toBeNull();
        expect(await prisma.alertRule.count({ where: { firingAlertId: { not: null } } })).toBe(0);
        expect(await prisma.alertMessage.count()).toBe(0);
    });

    it("sends a test alert and says why when it fails", async () => {
        expect((await call(member, "post", "/test", { channel: "SLACK" })).status).toBe(409);

        await call(admin, "post", "/slack", { url });
        expect((await call(member, "post", "/test", { channel: "SLACK" })).status).toBe(204);

        vi.mocked(fetch).mockResolvedValue(new Response("no_service", { status: 404 }));
        const failed = await call(member, "post", "/test", { channel: "SLACK" });
        expect(failed.status).toBe(502);
        expect((failed.body as { error: string }).error).toMatch(/no longer accepts/);
        expect((await call(viewer, "get", "")).body).toMatchObject({
            slack: { error: expect.stringMatching(/no longer accepts/) as string },
        });
    });

    it("sends the test email only to the person asking", async () => {
        expect((await call(member, "post", "/test", { channel: "EMAIL" })).status).toBe(204);
        expect(vi.mocked(sendMail).mock.calls.map(([mail]) => mail.to)).toEqual([
            "member@example.com",
        ]);
    });

    it("limits test alerts", async () => {
        const statuses = [];
        for (let attempt = 0; attempt < 6; attempt += 1) {
            statuses.push((await call(member, "post", "/test", { channel: "EMAIL" })).status);
        }

        expect(statuses).toEqual([204, 204, 204, 204, 204, 429]);
    });

    it("forgets everything when the project is deleted", async () => {
        await call(admin, "post", "/slack", { url });
        await call(viewer, "patch", "/email", { subscribed: true });
        await prisma.project.delete({ where: { id: projectId } });

        expect(await prisma.slackConnection.count()).toBe(0);
        expect(await prisma.alertEmail.count()).toBe(0);
        expect(await prisma.alertRule.count()).toBe(0);
    });
});
